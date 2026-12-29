using Dg.Daemon.Runtime;

namespace Dg.Daemon.Serve;

public sealed class StartupGate(DaemonRuntime runtime)
{
    private readonly object _lock = new();
    private bool _open;
    private string? _early;

    public void Request(string signal)
    {
        lock (_lock)
        {
            if (!_open)
            {
                _early ??= signal;
                return;
            }
        }
        runtime.Post(new ShutdownRequested(signal));
    }

    public void Open()
    {
        string? early;
        lock (_lock)
        {
            _open = true;
            early = _early;
            if (early is null)
            {
                runtime.Post(new Started());
                return;
            }
        }
        runtime.Post(new ShutdownRequested(early));
    }
}
