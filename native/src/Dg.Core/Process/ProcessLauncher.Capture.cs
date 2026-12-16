namespace Dg.Core.Process;

public sealed record CaptureResult(int Status, bool TimedOut, ReadOnlyMemory<byte> Stdout, ReadOnlyMemory<byte> Stderr)
{
    /// <summary>True when stdout passed its cap and the group was killed for it.</summary>
    public bool Overflowed { get; init; }

    /// <summary>False when a pipe was still open or failed after the grace, so the bytes may be cut short.</summary>
    public bool Drained { get; init; }
}

public static partial class ProcessLauncher
{
    private static readonly TimeSpan PipeCloseGrace = TimeSpan.FromMilliseconds(500);

    public static CaptureResult Capture(ProcessStart start, TimeSpan timeout) => Capture(start, timeout, int.MaxValue, int.MaxValue);

    /// <summary>Keeps at most the caps of each stream; stdout past its cap kills the group as a timeout does.</summary>
    public static CaptureResult Capture(ProcessStart start, TimeSpan timeout, int stdoutCap, int stderrCap)
    {
        ArgumentNullException.ThrowIfNull(start);
        using var child = StartGroup(start);
        using var budget = new CancellationTokenSource(timeout);
        var overflow = new OverflowFlag();
        using var stdout = new CaptureBuffer(child.Stdout, stdoutCap, () => overflow.Raise(budget));
        using var stderr = new CaptureBuffer(child.Stderr, stderrCap, null);
        var timedOut = false;
        int status;
        try
        {
            status = child.WaitForExitAsync(budget.Token).GetAwaiter().GetResult();
        }
        catch (OperationCanceledException)
        {
            timedOut = !overflow.Raised;
            try
            {
                KillTree(child.Pid, TimeSpan.Zero);
            }
            finally
            {
                status = WaitAfterKill(child);
            }
        }
        var drained = Task.WaitAll([stdout.Pump, stderr.Pump], PipeCloseGrace) && stdout.Pump.Result && stderr.Pump.Result;
        return new CaptureResult(status, timedOut, stdout.Snapshot(), stderr.Snapshot()) { Overflowed = overflow.Raised, Drained = drained };
    }

    private sealed class OverflowFlag
    {
        private int _raised;

        public bool Raised => Volatile.Read(ref _raised) == 1;

        public void Raise(CancellationTokenSource budget)
        {
            if (Interlocked.Exchange(ref _raised, 1) == 0)
                budget.Cancel();
        }
    }

    private static int WaitAfterKill(ChildProcess child)
    {
        using var grace = new CancellationTokenSource(PipeCloseGrace);
        try
        {
            return child.WaitForExitAsync(grace.Token).GetAwaiter().GetResult();
        }
        catch (OperationCanceledException)
        {
            return OperatingSystem.IsWindows() ? 1 : 128 + Posix.SigKill;
        }
    }

    private sealed class CaptureBuffer : IDisposable
    {
        private readonly Lock _gate = new();
        private readonly MemoryStream _bytes = new();
        private readonly Stream _source;
        private readonly int _cap;
        private readonly Action? _exceeded;

        public CaptureBuffer(Stream source, int cap, Action? exceeded)
        {
            _source = source;
            _cap = cap;
            _exceeded = exceeded;
            Pump = Task.Run(ReadAll);
        }

        public Task<bool> Pump { get; }

        public byte[] Snapshot()
        {
            lock (_gate)
                return _bytes.ToArray();
        }

        public void Dispose() => _source.Dispose();

        private async Task<bool> ReadAll()
        {
            var chunk = new byte[8192];
            try
            {
                int read;
                long total = 0;
                while ((read = await _source.ReadAsync(chunk).ConfigureAwait(false)) > 0)
                {
                    var keep = (int)Math.Clamp(_cap - total, 0, read);
                    total += read;
                    lock (_gate)
                        _bytes.Write(chunk, 0, keep);
                    if (total > _cap && _exceeded is not null)
                    {
                        _exceeded();
                        break;
                    }
                }
                return true;
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException)
            {
                return false;
            }
        }
    }
}
