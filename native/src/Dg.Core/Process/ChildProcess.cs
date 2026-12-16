using System.Diagnostics;

namespace Dg.Core.Process;

public sealed class ChildProcess : IDisposable
{
    private readonly System.Diagnostics.Process _process;
    private readonly Task _pumps;

    internal ChildProcess(System.Diagnostics.Process process, Stream stdout, Stream stderr, Task pumps)
    {
        _process = process;
        _pumps = pumps;
        Pid = process.Id;
        Stdout = stdout;
        Stderr = stderr;
    }

    public int Pid { get; }

    public Stream Stdout { get; }

    public Stream Stderr { get; }

    public async Task<int> WaitForExitAsync(CancellationToken ct)
    {
        await _process.WaitForExitAsync(ct).ConfigureAwait(false);
        await _pumps.WaitAsync(ct).ConfigureAwait(false);
        return _process.ExitCode;
    }

    public void Dispose() => _process.Dispose();
}
