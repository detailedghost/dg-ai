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
        return await handler.HandleAsync(request, abort).ConfigureAwait(false);
    }

    public ValueTask DisposeAsync()
    {
        BoundPort = null;
        return ValueTask.CompletedTask;
    }
}
