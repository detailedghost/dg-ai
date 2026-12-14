using System.Net.Sockets;

namespace Dg.Daemon.Tests.Rig;

public sealed class InMemoryHttpHost : IHttpHost
{
    private readonly HashSet<int> _taken = [];
    private readonly TaskCompletionSource<IDaemonHandler> _handler = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public int? BoundPort { get; private set; }

    public void Taking(params int[] ports)
    {
        foreach (var port in ports)
            _taken.Add(port);
    }

    public void Bind(int port)
    {
        if (_taken.Contains(port))
            throw new SocketException((int)SocketError.AddressAlreadyInUse);
        BoundPort = port;
    }

    public async Task ServeAsync(IDaemonHandler handler, CancellationToken ct)
    {
        _handler.TrySetResult(handler);
        try
        {
            await Task.Delay(Timeout.Infinite, ct).ConfigureAwait(false);
        }
        catch (OperationCanceledException) { }
    }

    public async Task<DaemonResponse> SendAsync(DaemonRequest request, CancellationToken abort = default)
    {
        var handler = await _handler.Task.WaitAsync(abort).ConfigureAwait(false);
        return await handler.HandleAsync(WithBody(request), abort).ConfigureAwait(false);
    }

    public async Task<(DaemonResponse Response, InMemorySocket? Socket)> OpenSocketAsync(DaemonRequest request, CancellationToken abort = default)
    {
        var handler = await _handler.Task.WaitAsync(abort).ConfigureAwait(false);
        var head = WithBody(request);
        var response = await handler.HandleAsync(head, abort).ConfigureAwait(false);
        if (!response.UpgradeToWebSocket)
            return (response, null);
        var socket = new InMemorySocket();
        _ = Task.Run(() => handler.OnSocketAsync(head, socket, abort).AsTask(), abort);
        return (response, socket);
    }

    private static DaemonRequest WithBody(DaemonRequest request)
    {
        var sourced = request.BodySource is null && !request.Body.IsEmpty ? request with { BodySource = new MemoryBody(request.Body) } : request;
        if (sourced.Header(Dg.Daemon.Wire.CliWire.SessionTokenHeader) is not { } token)
            return sourced;
        var headers = new Dictionary<string, string>(sourced.Headers, StringComparer.OrdinalIgnoreCase);
        headers.Remove(Dg.Daemon.Wire.CliWire.SessionTokenHeader);
        return sourced with { Headers = headers, SessionToken = new Dg.Core.Credentials.Secret(token) };
    }

    private sealed class MemoryBody(ReadOnlyMemory<byte> bytes) : IRequestBody
    {
        public ValueTask<BodyRead> ReadAsync(long cap, int headroom, CancellationToken ct)
        {
            if (bytes.Length > cap)
                return ValueTask.FromResult(BodyRead.Over);
            if (headroom == 0)
                return ValueTask.FromResult(new BodyRead(bytes, false));
            var buffer = new byte[headroom + bytes.Length];
            bytes.CopyTo(buffer.AsMemory(headroom));
            return ValueTask.FromResult(new BodyRead(buffer, false));
        }
    }

    public ValueTask DisposeAsync()
    {
        BoundPort = null;
        return ValueTask.CompletedTask;
    }
}
