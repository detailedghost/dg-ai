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
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(LocalProtocol.ConnectLimit);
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

    public async ValueTask<LocalReply?> PublishAsync(NostrEvent value, string to, IReadOnlyList<string> relays, string mode, CancellationToken ct) =>
        await TryCallAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = value,
                To = to,
                Relays = [.. relays],
                Mode = mode,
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
                return _subscribed ? null : await SubscribeOnceAsync(bounded.Token, ct).ConfigureAwait(false);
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

    private async ValueTask<IAsyncEnumerable<MessageInserted>?> SubscribeOnceAsync(CancellationToken limit, CancellationToken ct)
    {
        LocalReply? answer = null;
        try
        {
            var id = Interlocked.Increment(ref _next);
            await _connection.WriteAsync(FrameFlags.None, id, LocalJson.Write(new LocalRequest { Op = LocalProtocol.SubscribeOp }), limit).ConfigureAwait(false);
            while (answer is null && await _connection.ReadAsync(limit).ConfigureAwait(false) is { } frame)
            {
                if (frame.Header.RequestId != id || !frame.IsJson(FrameFlags.Response))
                    continue;
                if (LocalJson.ReadReply(frame.Payload) is not { Op: LocalProtocol.SubscribeOp } reply)
                    break;
                answer = reply;
            }
            _subscribed = answer is { Ok: true };
            return _subscribed ? Rows(id, ct) : null;
        }
        finally
        {
            if (answer is null)
                await _connection.DisposeAsync().ConfigureAwait(false);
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
                return null;
            var id = Interlocked.Increment(ref _next);
            if (request.Op == LocalProtocol.PublishOp)
                late.CancelAfter(limit);
            await _connection.WriteAsync(FrameFlags.None, id, LocalJson.Write(request), bounded.Token).ConfigureAwait(false);
            while (await _connection.ReadAsync(bounded.Token).ConfigureAwait(false) is { } frame)
            {
                if (frame.Header.RequestId == id && frame.IsJson(FrameFlags.Response))
                    return LocalJson.ReadReply(frame.Payload) is { } reply && reply.Op == request.Op ? reply : null;
            }
            return null;
        }
        finally
        {
            _call.Release();
        }
    }

    private static bool IsUnavailable(Exception e, CancellationToken caller) =>
        !caller.IsCancellationRequested
        && e is OperationCanceledException or IOException or SocketException or DgException or PluginTransportException
            or PluginContractException or UnauthorizedAccessException or JsonException or LocalFrameException or ObjectDisposedException;
}
