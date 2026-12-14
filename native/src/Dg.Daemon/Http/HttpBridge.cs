using System.Collections.Concurrent;
using System.Text;
using Dg.Daemon.Host;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public sealed class HttpBridge(TimeProvider? time = null) : IDaemonHandler
{
    public static readonly TimeSpan IdleTimeout = TimeSpan.FromSeconds(255);

    private readonly TimeProvider _time = time ?? TimeProvider.System;
    private readonly ConcurrentDictionary<long, Exchange> _open = new();
    private IMessagePoster? _poster;
    private SendFrameInterpreter? _sends;
    private int _port;
    private long _lastId;
    private long _lastSocketId;

    public void Attach(IMessagePoster poster)
    {
        ArgumentNullException.ThrowIfNull(poster);
        _poster = poster;
    }

    public async ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(request);
        var poster = _poster ?? throw new InvalidOperationException("Attach the bridge to a runtime before it serves.");
        var id = Interlocked.Increment(ref _lastId);
        var exchange = new Exchange(request.BodySource);
        _open[id] = exchange;
        using var registration = ct.Register(
            static state =>
            {
                var (bridge, requestId, open) = ((HttpBridge, long, Exchange))state!;
                bridge.Abort(requestId, open);
            },
            (this, id, exchange)
        );
        try
        {
            poster.Post(new HttpRequestReceived(id, request with { BodySource = null }));
            try
            {
                return await exchange.Answer.Task.WaitAsync(IdleTimeout, _time).ConfigureAwait(false);
            }
            catch (TimeoutException)
            {
                Abort(id, exchange);
                return await exchange.Answer.Task.ConfigureAwait(false);
            }
        }
        finally
        {
            _open.TryRemove(id, out _);
        }
    }

    public void AttachSockets(SendFrameInterpreter sends, int port)
    {
        ArgumentNullException.ThrowIfNull(sends);
        _sends = sends;
        _port = port;
    }

    public async ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct)
    {
        ArgumentNullException.ThrowIfNull(request);
        ArgumentNullException.ThrowIfNull(socket);
        if (_poster is not { } poster || _sends is not { } sends)
            return;
        var id = Interlocked.Increment(ref _lastSocketId);
        var origin = request.Header("Origin");
        var kind = request.Path == ChatFormat.CliPath ? SocketKind.Cli : SocketKind.Ws;
        sends.Add(id, socket);
        poster.Post(new SocketOpened(id, kind, origin, Origin.IsLocalPageOrigin(origin, _port)) { Capability = CapabilityOf(kind, request) });
        try
        {
            while (await socket.ReceiveTextAsync(ct).ConfigureAwait(false) is { } text)
            {
                var wire = socket.LastMessageBytes;
                poster.Post(new SocketFrameReceived(id, Encoding.UTF8.GetBytes(text), wire >= 0 ? wire : null));
            }
        }
        catch (OperationCanceledException) { }
        finally
        {
            sends.Remove(id);
            poster.Post(new SocketClosed(id));
        }
    }

    private static Capability? CapabilityOf(SocketKind kind, DaemonRequest request) =>
        kind == SocketKind.Cli && request.Header(CliWire.SessionIdHeader) is { Length: > 0 } sessionId && request.SessionToken is { } token
            ? new Capability(sessionId, token)
            : null;

    public bool Complete(long requestId, DaemonResponse response) =>
        _open.TryGetValue(requestId, out var exchange) && exchange.Answer.TrySetResult(response);

    public ValueTask<BodyRead?> ReadBodyAsync(long requestId, long cap, int headroom, CancellationToken ct)
    {
        if (!_open.TryGetValue(requestId, out var exchange))
            return ValueTask.FromResult<BodyRead?>(null);
        if (exchange.Body is not null)
            return Read(exchange.Body, cap, headroom, ct);
        return ValueTask.FromResult<BodyRead?>(headroom > 0 ? new BodyRead(new byte[headroom], false) : BodyRead.Empty);
    }

    private static async ValueTask<BodyRead?> Read(IRequestBody body, long cap, int headroom, CancellationToken ct) =>
        await body.ReadAsync(cap, headroom, ct).ConfigureAwait(false);

    public void Abort(long requestId)
    {
        if (_open.TryGetValue(requestId, out var exchange))
            Abort(requestId, exchange);
    }

    private void Abort(long requestId, Exchange exchange)
    {
        if (!_open.TryGetValue(requestId, out var current) || !ReferenceEquals(current, exchange))
            return;
        if (exchange.Answer.TrySetCanceled())
            _poster?.Post(new HttpClientAborted(requestId));
    }

    private sealed class Exchange(IRequestBody? body)
    {
        public IRequestBody? Body { get; } = body;

        public TaskCompletionSource<DaemonResponse> Answer { get; } =
            new(TaskCreationOptions.RunContinuationsAsynchronously);
    }
}
