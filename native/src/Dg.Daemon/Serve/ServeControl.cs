using Dg.Daemon.Runtime;

namespace Dg.Daemon.Serve;

public sealed class ServeControl
{
    private DaemonRuntime? _runtime;
    private CancellationTokenSource? _hostStop;
    private int _exit;
    private int _failure;

    public int ExitCode => Volatile.Read(ref _failure) is var failure and not 0 ? failure : Volatile.Read(ref _exit);

    public void Attach(DaemonRuntime runtime, CancellationTokenSource hostStop)
    {
        ArgumentNullException.ThrowIfNull(runtime);
        ArgumentNullException.ThrowIfNull(hostStop);
        _runtime = runtime;
        _hostStop = hostStop;
    }

    public void Fail(int code) => Interlocked.CompareExchange(ref _failure, code, 0);

    public void Exit(int code)
    {
        Volatile.Write(ref _exit, code);
        _hostStop?.Cancel();
        _runtime?.Complete();
    }
}
