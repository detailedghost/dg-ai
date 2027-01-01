using System.Net.Sockets;
using System.Runtime.CompilerServices;
using System.Text.Json;
using Dg.Core.Errors;
using Dg.Core.Plugins.Contract;
using Dg.Core.Transport.Http;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Local;

internal sealed class LocalClient : IAsyncDisposable
{
    private readonly LocalConnection _connection;
    private readonly SemaphoreSlim _call = new(1, 1);
    private uint _next;
    private volatile bool _subscribed;

    private readonly TimeProvider _time;

    private LocalClient(LocalConnection connection, TimeProvider time)
    {
        _connection = connection;
        _time = time;
    }

    public static ValueTask<LocalClient?> ConnectAsync(string phoneRoot, CancellationToken ct) =>
        ConnectAsync(phoneRoot, TimeProvider.System, ct);

    internal static async ValueTask<LocalClient?> ConnectAsync(string phoneRoot, TimeProvider time, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrEmpty(phoneRoot);
        using var late = new CancellationTokenSource(LocalProtocol.ConnectLimit, time);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct, late.Token);
        LocalConnection? connection = null;
        var handedOver = false;
        try
        {
            connection = new LocalConnection(await LocalEndpoint.ConnectAsync(phoneRoot, limit.Token).ConfigureAwait(false));
            var client = new LocalClient(connection, time);
            var hello = await client.CallAsync(
                new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = LocalProtocol.Version },
                LocalProtocol.ConnectLimit,
                limit.Token
            ).ConfigureAwait(false);
            if (hello is { Ok: true, Protocol: LocalProtocol.Version })
            {
                handedOver = true;
                return client;
            }
        }
        catch (Exception e) when (IsUnavailable(e, ct)) { }
        finally
        {
            if (!handedOver && connection is not null)
                await connection.DisposeAsync().ConfigureAwait(false);
        }
        return null;
    }

    public async ValueTask<LocalReply?> PublishAsync(NostrEvent value, string to, IReadOnlyList<string> relays, string mode, long? confirmMs, CancellationToken ct) =>
        await TryCallAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = value,
                To = to,
                Relays = [.. relays],
                Mode = mode,
                ConfirmMs = confirmMs,
            },
            LocalProtocol.PublishLimit,
            ct
        ).ConfigureAwait(false);

    public async ValueTask<IReadOnlyList<LinkState>?> LinksAsync(CancellationToken ct)
    {
        var reply = await TryCallAsync(new LocalRequest { Op = LocalProtocol.LinksOp }, LocalProtocol.AnswerLimit, ct).ConfigureAwait(false);
        return reply is { Ok: true } ? reply.Links ?? [] : null;
    }

    public async ValueTask<IAsyncEnumerable<MessageInserted>?> SubscribeAsync(CancellationToken ct)
    {
        try
        {
            using var late = new CancellationTokenSource(LocalProtocol.AnswerLimit, _time);
            using var bounded = CancellationTokenSource.CreateLinkedTokenSource(ct, late.Token);
            await _call.WaitAsync(bounded.Token).ConfigureAwait(false);
            try
            {
                if (_subscribed)
                    return null;
                var (id, reply) = await ExchangeAsync(new LocalRequest { Op = LocalProtocol.SubscribeOp }, bounded.Token).ConfigureAwait(false);
                _subscribed = reply is { Ok: true };
                return _subscribed ? Rows(id, ct) : null;
            }
            finally
            {
                _call.Release();
            }
        }
        catch (Exception e) when (IsUnavailable(e, ct))
        {
            return null;
        }
    }

    public ValueTask DisposeAsync() => _connection.DisposeAsync();

    private async IAsyncEnumerable<MessageInserted> Rows(uint id, [EnumeratorCancellation] CancellationToken ct)
    {
        while (true)
        {
            LocalReply? row = null;
            try
            {
                while (row is null && await _connection.ReadAsync(ct).ConfigureAwait(false) is { } frame)
                {
                    if (frame.Header.RequestId == id && frame.IsJson(FrameFlags.Event))
                        row = LocalJson.ReadReply(frame.Payload);
                }
            }
            catch (Exception e) when (IsUnavailable(e, ct))
            {
                yield break;
            }
            if (row is null)
                yield break;
            if (row is { Op: LocalProtocol.RowOp, Id: { } rowId })
                yield return new MessageInserted(rowId, row.Ext, row.PeerExt);
        }
    }

    private async ValueTask<LocalReply?> TryCallAsync(LocalRequest request, TimeSpan limit, CancellationToken ct)
    {
        try
        {
            return await CallAsync(request, limit, ct).ConfigureAwait(false);
        }
        catch (Exception e) when (IsUnavailable(e, ct))
        {
            return null;
        }
    }

    private async ValueTask<LocalReply?> CallAsync(LocalRequest request, TimeSpan limit, CancellationToken ct)
    {
        using var late = new CancellationTokenSource(limit, _time);
        using var bounded = CancellationTokenSource.CreateLinkedTokenSource(ct, late.Token);
        await _call.WaitAsync(bounded.Token).ConfigureAwait(false);
        try
        {
            if (_subscribed)
                return request.Op == LocalProtocol.PublishOp ? Refused(request.Op) : null;
            if (request.Op == LocalProtocol.PublishOp)
                late.CancelAfter(limit);
            var (_, reply) = await ExchangeAsync(request, bounded.Token).ConfigureAwait(false);
            return reply;
        }
        finally
        {
            _call.Release();
        }
    }

    /// <summary>Closes the connection when a sent request gets no clear answer.</summary>
    private async ValueTask<(uint Id, LocalReply? Reply)> ExchangeAsync(LocalRequest request, CancellationToken ct)
    {
        var id = ++_next;
        var payload = LocalJson.Write(request);
        if (payload.Length > LocalProtocol.MaxFrameBytes)
            return (id, Refused(request.Op, "too-large"));
        LocalReply? answer = null;
        try
        {
            await _connection.WriteAsync(FrameFlags.None, id, payload, ct).ConfigureAwait(false);
            while (await _connection.ReadAsync(ct).ConfigureAwait(false) is { } frame)
            {
                if (frame.Header.RequestId != id || !frame.IsJson(FrameFlags.Response))
                    continue;
                if (LocalJson.ReadReply(frame.Payload) is { } reply && reply.Op == request.Op)
                    answer = reply;
                break;
            }
            return (id, answer);
        }
        finally
        {
            if (answer is null)
                await _connection.DisposeAsync().ConfigureAwait(false);
        }
    }

    private static LocalReply Refused(string op, string error = "subscribed") => new() { Op = op, Ok = false, Error = error };

    private static bool IsUnavailable(Exception e, CancellationToken caller) =>
        !caller.IsCancellationRequested
        && e is OperationCanceledException or IOException or SocketException or DgException or PluginTransportException
            or PluginContractException or UnauthorizedAccessException or JsonException or LocalFrameException or ObjectDisposedException;
}
