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

    private LocalClient(LocalConnection connection) => _connection = connection;

    public static async ValueTask<LocalClient?> ConnectAsync(string phoneRoot, CancellationToken ct)
    {
        ArgumentException.ThrowIfNullOrEmpty(phoneRoot);
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(LocalProtocol.ConnectLimit);
        LocalConnection? connection = null;
        var handedOver = false;
        try
        {
            connection = new LocalConnection(await LocalEndpoint.ConnectAsync(phoneRoot, limit.Token).ConfigureAwait(false));
            var client = new LocalClient(connection);
            var hello = await client.CallAsync(
                new LocalRequest { Op = LocalProtocol.HelloOp, Protocol = LocalProtocol.Version },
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
            ct
        ).ConfigureAwait(false);

    public async ValueTask<IReadOnlyList<LinkState>?> LinksAsync(CancellationToken ct)
    {
        var reply = await TryCallAsync(new LocalRequest { Op = LocalProtocol.LinksOp }, ct).ConfigureAwait(false);
        return reply is { Ok: true } ? reply.Links ?? [] : null;
    }

    public async ValueTask<IAsyncEnumerable<MessageInserted>?> SubscribeAsync(CancellationToken ct)
    {
        var id = Interlocked.Increment(ref _next);
        try
        {
            await _call.WaitAsync(ct).ConfigureAwait(false);
            try
            {
                if (_subscribed)
                    return null;
                _subscribed = true;
            }
            finally
            {
                _call.Release();
            }
            await _connection.WriteAsync(FrameFlags.None, id, LocalJson.Write(new LocalRequest { Op = LocalProtocol.SubscribeOp }), ct).ConfigureAwait(false);
            while (await _connection.ReadAsync(ct).ConfigureAwait(false) is { } frame)
            {
                if (frame.Header.RequestId == id && frame.IsJson(FrameFlags.Response))
                    return LocalJson.ReadReply(frame.Payload) is { Op: LocalProtocol.SubscribeOp, Ok: true } ? Rows(id, ct) : null;
            }
            return null;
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

    private async ValueTask<LocalReply?> TryCallAsync(LocalRequest request, CancellationToken ct)
    {
        try
        {
            return await CallAsync(request, ct).ConfigureAwait(false);
        }
        catch (Exception e) when (IsUnavailable(e, ct))
        {
            return null;
        }
    }

    private async ValueTask<LocalReply?> CallAsync(LocalRequest request, CancellationToken ct)
    {
        await _call.WaitAsync(ct).ConfigureAwait(false);
        try
        {
            if (_subscribed)
                return null;
            var id = Interlocked.Increment(ref _next);
            await _connection.WriteAsync(FrameFlags.None, id, LocalJson.Write(request), ct).ConfigureAwait(false);
            while (await _connection.ReadAsync(ct).ConfigureAwait(false) is { } frame)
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
