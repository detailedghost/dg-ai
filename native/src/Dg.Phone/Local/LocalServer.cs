using System.Text.Json;
using Dg.Core.Plugins.Contract;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Send.Routes;
using Dg.Phone.Store;

namespace Dg.Phone.Local;

internal sealed record LocalServerOptions
{
    public required string PhoneRoot { get; init; }

    public required PhoneDb Db { get; init; }

    public required IRelayPool Pool { get; init; }

    public required Func<IReadOnlyList<string>> OwnRelays { get; init; }

    public required TimeProvider Time { get; init; }

    public Func<long> ConfirmMs { get; init; } = static () => RelayPublisher.DefaultConfirmMs;

    public required Action<string> Log { get; init; }

    public Func<List<LinkState>>? Links { get; init; }
}

internal sealed class LocalServer : IAsyncDisposable
{
    private readonly ILocalAcceptor _acceptor;
    private readonly LocalServerOptions _o;
    private readonly SubscribeHub _hub = new();
    private readonly PublishHandler _publish;
    private readonly CancellationTokenSource _stop = new();
    private readonly Action<MessageInserted> _onInsert;
    private readonly Task _loop;
    private readonly Lock _gate = new();
    private readonly HashSet<Task> _clients = [];
    private static readonly TimeSpan AcceptRetry = TimeSpan.FromMilliseconds(100);
    private int _count;

    private LocalServer(ILocalAcceptor acceptor, LocalServerOptions options)
    {
        _acceptor = acceptor;
        _o = options;
        _publish = new PublishHandler(
            WrapRouter.Create(new RelayRoute(options.Pool, options.Db, options.OwnRelays, options.Time, _stop.Token)),
            options.OwnRelays,
            options.ConfirmMs
        );
        _onInsert = _hub.Publish;
        options.Db.MessageCommitted += _onInsert;
        _loop = Task.Run(AcceptLoopAsync);
    }

    public static LocalServer? Start(LocalServerOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        var acceptor = LocalEndpoint.Open(options.PhoneRoot, options.Log);
        return acceptor is null ? null : new LocalServer(acceptor, options);
    }

    internal static LocalServer StartWith(ILocalAcceptor acceptor, LocalServerOptions options) => new(acceptor, options);

    public async ValueTask DisposeAsync()
    {
        if (_stop.IsCancellationRequested)
            return;
        _o.Db.MessageCommitted -= _onInsert;
        await _stop.CancelAsync().ConfigureAwait(false);
        await _acceptor.DisposeAsync().ConfigureAwait(false);
        await _loop.ConfigureAwait(false);
        Task[] open;
        lock (_gate)
            open = [.. _clients];
        await Task.WhenAll(open).ConfigureAwait(false);
        _stop.Dispose();
    }

    private async Task AcceptLoopAsync()
    {
        while (!_stop.IsCancellationRequested)
        {
            try
            {
                var stream = await _acceptor.AcceptAsync(_stop.Token).ConfigureAwait(false);
                if (Interlocked.Increment(ref _count) > LocalProtocol.MaxClients)
                {
                    Interlocked.Decrement(ref _count);
                    await stream.DisposeAsync().ConfigureAwait(false);
                    continue;
                }
                Track(Task.Run(() => ServeAsync(stream)));
            }
            catch (Exception e) when (_stop.IsCancellationRequested && e is OperationCanceledException or ObjectDisposedException)
            {
                return;
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                _o.Log($"phone: local socket accept failed: {e.GetType().Name}");
                try
                {
                    await Task.Delay(AcceptRetry, _stop.Token).ConfigureAwait(false);
                }
                catch (OperationCanceledException)
                {
                    return;
                }
            }
        }
    }

    private void Track(Task task)
    {
        lock (_gate)
            _clients.Add(task);
        _ = task.ContinueWith(
            finished =>
            {
                lock (_gate)
                    _clients.Remove(finished);
            },
            TaskScheduler.Default
        );
    }

    private async Task ServeAsync(Stream stream)
    {
        using var client = CancellationTokenSource.CreateLinkedTokenSource(_stop.Token);
        await using var connection = new LocalConnection(stream);
        HashSet<Task> pending = [];
        SubscribeHub.Subscriber? subscriber = null;
        try
        {
            if (!await HelloAsync(connection, client.Token).ConfigureAwait(false))
                return;
            var inFlight = 0;
            while (await connection.ReadAsync(client.Token).ConfigureAwait(false) is { } frame)
            {
                var request = frame.IsJson(FrameFlags.None) ? Parse(frame.Payload) : null;
                if (request is null)
                {
                    await ReplyAsync(connection, frame.Header.RequestId, Failure("?", "bad-request"), client.Token).ConfigureAwait(false);
                    return;
                }
                var id = frame.Header.RequestId;
                switch (request.Op)
                {
                    case LocalProtocol.PublishOp:
                        if (Interlocked.Increment(ref inFlight) > LocalProtocol.MaxPublishPerClient)
                        {
                            Interlocked.Decrement(ref inFlight);
                            await ReplyAsync(connection, id, Failure(LocalProtocol.PublishOp, "busy"), client.Token).ConfigureAwait(false);
                            break;
                        }
                        Remember(pending, CloseOnFaultAsync(PublishAsync(connection, id, request, () => Interlocked.Decrement(ref inFlight), client.Token), client));
                        break;
                    case LocalProtocol.SubscribeOp when subscriber is null:
                        subscriber = _hub.Add(client.Cancel);
                        await ReplyAsync(connection, id, SubscribeHandler.Ack(), client.Token).ConfigureAwait(false);
                        Remember(pending, CloseOnFaultAsync(SubscribeHandler.PumpAsync(subscriber, connection, id, client.Token), client));
                        break;
                    case LocalProtocol.LinksOp:
                        await ReplyAsync(connection, id, LinksHandler.Handle(_o.Links), client.Token).ConfigureAwait(false);
                        break;
                    default:
                        await ReplyAsync(connection, id, Failure(request.Op, "bad-op"), client.Token).ConfigureAwait(false);
                        break;
                }
            }
        }
        catch (Exception e) when (e is OperationCanceledException or IOException or ObjectDisposedException or JsonException or LocalFrameException or PluginContractException or System.Net.Sockets.SocketException) { }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            _o.Log($"phone: local client failed: {e.GetType().Name}");
        }
        finally
        {
            await client.CancelAsync().ConfigureAwait(false);
            if (subscriber is not null)
                _hub.Remove(subscriber);
            try
            {
                Task[] rest;
                lock (pending)
                    rest = [.. pending];
                await Task.WhenAll(rest).ConfigureAwait(false);
            }
            catch (Exception e) when (e is not OutOfMemoryException) { }
            Interlocked.Decrement(ref _count);
        }
    }

    private static void Remember(HashSet<Task> pending, Task task)
    {
        lock (pending)
            pending.Add(task);
        _ = task.ContinueWith(
            finished =>
            {
                lock (pending)
                    pending.Remove(finished);
            },
            TaskScheduler.Default
        );
    }

    private static LocalRequest? Parse(byte[] payload)
    {
        try
        {
            return LocalJson.ReadRequest(payload);
        }
        catch (JsonException)
        {
            return null;
        }
    }

    private async ValueTask<bool> HelloAsync(LocalConnection connection, CancellationToken ct)
    {
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(LocalProtocol.HelloTimeout);
        var frame = await connection.ReadAsync(limit.Token).ConfigureAwait(false);
        if (frame is not { } first || !first.IsJson(FrameFlags.None))
            return false;
        var request = LocalJson.ReadRequest(first.Payload);
        var ok = request is { Op: LocalProtocol.HelloOp, Protocol: LocalProtocol.Version };
        await ReplyAsync(
            connection,
            first.Header.RequestId,
            new LocalReply
            {
                Op = LocalProtocol.HelloOp,
                Ok = ok,
                Protocol = LocalProtocol.Version,
            },
            ct
        ).ConfigureAwait(false);
        return ok;
    }

    private async Task PublishAsync(LocalConnection connection, uint id, LocalRequest request, Action done, CancellationToken ct)
    {
        try
        {
            var reply = await _publish.HandleAsync(request, ct).ConfigureAwait(false);
            await ReplyAsync(connection, id, reply, ct).ConfigureAwait(false);
        }
        finally
        {
            done();
        }
    }

    private static async Task CloseOnFaultAsync(Task work, CancellationTokenSource client)
    {
        try
        {
            await work.ConfigureAwait(false);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            await client.CancelAsync().ConfigureAwait(false);
        }
    }

    private static ValueTask ReplyAsync(LocalConnection connection, uint id, LocalReply reply, CancellationToken ct) =>
        connection.WriteAsync(FrameFlags.Response, id, LocalJson.Write(reply), ct);

    private static LocalReply Failure(string op, string error) =>
        new()
        {
            Op = op,
            Ok = false,
            Error = error,
        };
}
