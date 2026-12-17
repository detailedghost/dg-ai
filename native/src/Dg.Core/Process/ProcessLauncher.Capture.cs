using System.Diagnostics;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.Cryptography;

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
        var grace = Stopwatch.StartNew();
        var outDrained = stdout.Drain(PipeCloseGrace);
        var errDrained = stderr.Drain(PipeCloseGrace - grace.Elapsed);
        var drained = outDrained && errDrained;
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

    internal sealed class CaptureBuffer : IDisposable
    {
        private const int PollSliceMs = 100;
        private const int CancelAttempts = 20;

        private readonly Lock _gate = new();
        private readonly WipingBuffer _bytes = new();
        private readonly byte[] _chunk = new byte[8192];
        private readonly Stream _source;
        private readonly int _cap;
        private readonly Action? _exceeded;
        private readonly ManualResetEventSlim _finished = new();
        private readonly Thread _reader;
        private volatile bool _abandoned;
        private volatile bool _complete;

        public CaptureBuffer(Stream source, int cap, Action? exceeded)
        {
            _source = source;
            _cap = cap;
            _exceeded = exceeded;
            _reader = new Thread(ReadAll, 256 * 1024) { IsBackground = true, Name = "dg-capture-reader" };
            _reader.Start();
        }

        internal byte[] Backing => _bytes.Backing;

        internal byte[] Chunk => _chunk;

        public byte[] Snapshot()
        {
            lock (_gate)
                return _bytes.ToArray();
        }

        public bool Drain(TimeSpan grace)
        {
            if (_finished.Wait(grace < TimeSpan.Zero ? TimeSpan.Zero : grace))
                return _complete;
            _abandoned = true;
            Interrupt();
            return false;
        }

        public void Dispose()
        {
            _abandoned = true;
            Interrupt();
            _source.Dispose();
            lock (_gate)
                _bytes.Wipe();
        }

        private void Interrupt()
        {
            for (var attempt = 0; attempt < CancelAttempts && !_finished.IsSet; attempt++)
            {
                if (OperatingSystem.IsWindows() && HandleOf(_source) is { IsClosed: false } handle)
                    CancelIoEx(handle, 0);
                _finished.Wait(TimeSpan.FromMilliseconds(PollSliceMs / 2));
            }
        }

        private static SafeHandle? HandleOf(Stream stream) =>
            stream switch
            {
                FileStream file => file.SafeFileHandle,
                PipeStream pipe => pipe.SafePipeHandle,
                _ => null,
            };

        private void ReadAll()
        {
            var handle = HandleOf(_source);
            var held = false;
            try
            {
                handle?.DangerousAddRef(ref held);
                Pump(handle is not null && held && !OperatingSystem.IsWindows() ? (int)handle.DangerousGetHandle() : -1);
            }
            catch (Exception ex) when (ex is IOException or ObjectDisposedException or OperationCanceledException)
            {
                _complete = false;
            }
            finally
            {
                CryptographicOperations.ZeroMemory(_chunk);
                if (held)
                    handle!.DangerousRelease();
                _finished.Set();
            }
        }

        private void Pump(int pollFd)
        {
            long total = 0;
            while (!_abandoned)
            {
                if (pollFd >= 0 && !Readable(pollFd))
                    continue;
                var read = _source.Read(_chunk);
                if (read == 0)
                    break;
                var keep = (int)Math.Clamp(_cap - total, 0, read);
                total += read;
                lock (_gate)
                    _bytes.Write(_chunk.AsSpan(0, keep));
                CryptographicOperations.ZeroMemory(_chunk.AsSpan(0, read));
                if (total > _cap && _exceeded is not null)
                {
                    _exceeded();
                    break;
                }
            }
            _complete = !_abandoned;
        }

        private static bool Readable(int fd)
        {
            var poll = new Posix.PollFd { Fd = fd, Events = Posix.PollIn };
            return Posix.poll(ref poll, 1, PollSliceMs) > 0;
        }
    }
}
