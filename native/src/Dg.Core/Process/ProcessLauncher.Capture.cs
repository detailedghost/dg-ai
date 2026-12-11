namespace Dg.Core.Process;

public sealed record CaptureResult(int Status, bool TimedOut, ReadOnlyMemory<byte> Stdout, ReadOnlyMemory<byte> Stderr);

public static partial class ProcessLauncher
{
    private static readonly TimeSpan PipeCloseGrace = TimeSpan.FromMilliseconds(500);

    public static CaptureResult Capture(ProcessStart start, TimeSpan timeout)
    {
        ArgumentNullException.ThrowIfNull(start);
        using var child = StartGroup(start);
        using var stdout = new CaptureBuffer(child.Stdout);
        using var stderr = new CaptureBuffer(child.Stderr);
        var timedOut = false;
        int status;
        using (var budget = new CancellationTokenSource(timeout))
        {
            try
            {
                status = child.WaitForExitAsync(budget.Token).GetAwaiter().GetResult();
            }
            catch (OperationCanceledException)
            {
                timedOut = true;
                try
                {
                    KillTree(child.Pid, TimeSpan.Zero);
                }
                finally
                {
                    status = WaitAfterKill(child);
                }
            }
        }
        Task.WaitAll([stdout.Pump, stderr.Pump], PipeCloseGrace);
        return new CaptureResult(status, timedOut, stdout.Snapshot(), stderr.Snapshot());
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

        public CaptureBuffer(Stream source)
        {
            _source = source;
            Pump = Task.Run(ReadAll);
        }

        public Task Pump { get; }

        public byte[] Snapshot()
        {
            lock (_gate)
                return _bytes.ToArray();
        }

        public void Dispose() => _source.Dispose();

        private async Task ReadAll()
        {
            var chunk = new byte[8192];
            try
            {
                int read;
                while ((read = await _source.ReadAsync(chunk).ConfigureAwait(false)) > 0)
                {
                    lock (_gate)
                        _bytes.Write(chunk, 0, read);
                }
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        }
    }
}
