using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Core.Redact;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

/// <summary>Owns each child process handle and its scrubber buffers; posts ChildOutput and then ChildExited.</summary>
public sealed class ChildInterpreter : IEffectInterpreter, IDisposable
{
    public const int DefaultGraceMs = 2000;

    /// <summary>The most ChildOutput messages of one child that may wait for an AckChildOutput.</summary>
    public const int OutputWindow = 8;

    private const int ChunkBytes = 16 * 1024;
    private const long DrainByteLimit = 4 * 1024 * 1024;
    private const string NotFound = "ENOENT";

    private static readonly UTF8Encoding Utf8 = new(false);

    private readonly ConcurrentDictionary<string, Running> _running = new(StringComparer.Ordinal);

    public bool Handles(IDaemonEffect effect) => effect is StartChild or KillChild or AckChildOutput;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        ArgumentNullException.ThrowIfNull(poster);
        switch (effect)
        {
            case StartChild { ReportsStartFailure: true } start:
                return TryStart(start, poster);
            case StartChild start:
                Start(start, poster);
                return null;
            case KillChild kill:
                if (_running.TryGetValue(kill.Key, out var killed))
                {
                    Signal(killed.Process.Pid, TimeSpan.FromMilliseconds(kill.GraceMs));
                    if (!kill.KeepsOutput)
                    {
                        killed.Credits.Cancel();
                        killed.Process.Stdout.Dispose();
                        killed.Process.Stderr.Dispose();
                    }
                }
                return null;
            case AckChildOutput ack:
                if (_running.TryGetValue(ack.Key, out var acked))
                    acked.Credits.Give();
                return null;
            default:
                throw new InvalidOperationException($"the child interpreter does not run {effect.GetType().Name}");
        }
    }

    public void Dispose()
    {
        foreach (var running in _running.Values)
        {
            running.Credits.Cancel();
            try
            {
                ProcessLauncher.KillTree(running.Process.Pid, TimeSpan.Zero);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException) { }
        }
    }

    private ChildStartFailed? TryStart(StartChild start, IMessagePoster poster)
    {
        try
        {
            if (!OperatingSystem.IsWindows() && MissingInterpreter(Resolve(start.Start)))
                return new ChildStartFailed(start.Key, NotFound, $"spawn {start.Start.Program} ENOENT");
            Start(start, poster);
            return null;
        }
        catch (ProcessLaunchException ex) when (ex.Message.StartsWith("cannot find executable", StringComparison.Ordinal))
        {
            return new ChildStartFailed(start.Key, NotFound, ex.Message);
        }
        catch (Exception ex) when (ex is ProcessLaunchException or System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException)
        {
            var native = (ex as System.ComponentModel.Win32Exception ?? ex.InnerException as System.ComponentModel.Win32Exception)?.NativeErrorCode;
            return new ChildStartFailed(start.Key, native == 2 ? NotFound : null, ex.Message);
        }
    }

    /// <summary>True for a #! script whose interpreter file is missing, which execve answers with ENOENT.</summary>
    private static bool MissingInterpreter(string program)
    {
        Span<byte> head = stackalloc byte[256];
        int read;
        try
        {
            using var file = File.OpenHandle(program, FileMode.Open, FileAccess.Read);
            read = RandomAccess.Read(file, head, 0);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return false;
        }
        if (read < 3 || head[0] != (byte)'#' || head[1] != (byte)'!')
            return false;
        var line = head[2..read];
        var end = line.IndexOfAny((byte)'\n', (byte)'\r');
        if (end >= 0)
            line = line[..end];
        line = line.TrimStart(" \t"u8);
        var stop = line.IndexOfAny((byte)' ', (byte)'\t');
        var interpreter = Utf8.GetString(stop < 0 ? line : line[..stop]);
        return interpreter.Length > 0 && !File.Exists(interpreter);
    }

    private void Start(StartChild start, IMessagePoster poster)
    {
        var child = ProcessLauncher.StartGroup(
            start.Start with
            {
                Program = Resolve(start.Start),
                Stdin = StdinMode.Null,
                Stdout = OutputMode.Pipe,
                Stderr = OutputMode.Pipe,
            }
        );
        var running = new Running(child, new OutputCredits());
        if (!_running.TryAdd(start.Key, running))
        {
            ProcessLauncher.KillTree(child.Pid, TimeSpan.Zero);
            child.Stdout.Dispose();
            child.Stderr.Dispose();
            child.Dispose();
            throw new InvalidOperationException($"a child with the key {start.Key} is already running");
        }
        var values = new string[start.Values.Count];
        for (var i = 0; i < values.Length; i++)
            values[i] = start.Values[i].Reveal();
        _ = Task.Run(() => WatchAsync(start.Key, running, values, start.DrainGraceMs, start.DrainsAllOutput, poster));
    }

    internal static string Resolve(ProcessStart start)
    {
        var program = start.Program;
        var resolved =
            Path.GetFileName(program).Length != program.Length
                ? ExecutableLookup.Which(Path.GetFullPath(Path.Combine(start.Cwd ?? Environment.CurrentDirectory, program)))
            : start.Environment is { } env && ProcessEnvironment.Has(env, "PATH") ? ExecutableLookup.Which(program, env)
            : ExecutableLookup.Which(program);
        return Path.GetFullPath(resolved ?? throw new ProcessLaunchException($"cannot find executable {program}"));
    }

    private async Task WatchAsync(
        string key,
        Running running,
        string[] values,
        int? drainGraceMs,
        bool drainsAllOutput,
        IMessagePoster poster
    )
    {
        var child = running.Process;
        var exitCode = -1;
        try
        {
            var exit = drainGraceMs is null ? null : child.WaitForExitAsync(CancellationToken.None);
            var drain = exit is null || !drainsAllOutput ? null : new Drain(exit, TimeSpan.FromMilliseconds(drainGraceMs!.Value));
            var output = Task.WhenAll(
                PumpAsync(child.Stdout, key, ChildStream.Stdout, values, running.Credits, drain, poster),
                PumpAsync(child.Stderr, key, ChildStream.Stderr, values, running.Credits, drain, poster)
            );
            if (exit is not null)
            {
                exitCode = await exit.ConfigureAwait(false);
                poster.Post(new ChildWaited(key));
                if (drain is null && await Task.WhenAny(output, Task.Delay(drainGraceMs!.Value)).ConfigureAwait(false) != output)
                {
                    running.Credits.Cancel();
                    child.Stdout.Dispose();
                    child.Stderr.Dispose();
                }
                else
                {
                    await output.ConfigureAwait(false);
                }
            }
            else
            {
                await output.ConfigureAwait(false);
                exitCode = await child.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
            }
        }
        finally
        {
            _running.TryRemove(key, out _);
            if (!OperatingSystem.IsWindows())
                Signal(child.Pid, TimeSpan.FromMilliseconds(DefaultGraceMs));
            child.Stdout.Dispose();
            child.Stderr.Dispose();
            child.Dispose();
            poster.Post(new ChildExited(key, exitCode));
        }
    }

    private static async Task PumpAsync(
        Stream source,
        string key,
        ChildStream stream,
        string[] values,
        OutputCredits credits,
        Drain? drain,
        IMessagePoster poster
    )
    {
        var scrubber = new StreamScrubber(values);
        var decoder = Utf8.GetDecoder();
        var bytes = new byte[ChunkBytes];
        var chars = new char[Utf8.GetMaxCharCount(ChunkBytes)];
        var rawPending = 0;
        var readAfterExit = 0L;
        var waited = TimeSpan.Zero;
        try
        {
            while (true)
            {
                var afterExit = drain?.Exit.IsCompleted is true;
                var reading = source.ReadAsync(bytes).AsTask();
                if (drain is not null)
                {
                    waited += await drain.WaitAsync(reading, waited).ConfigureAwait(false);
                    if (!reading.IsCompleted)
                    {
                        source.Dispose();
                        break;
                    }
                }
                var read = await reading.ConfigureAwait(false);
                if (read == 0)
                    break;
                rawPending += read;
                var count = decoder.GetChars(bytes, 0, read, chars, 0, flush: false);
                await EmitAsync(scrubber.Push(new string(chars, 0, count))).ConfigureAwait(false);
                if (afterExit && (readAfterExit += read) >= DrainByteLimit)
                {
                    source.Dispose();
                    break;
                }
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        var tail = decoder.GetChars([], 0, 0, chars, 0, flush: true);
        await EmitAsync(scrubber.Push(new string(chars, 0, tail)) + scrubber.Flush(), last: true).ConfigureAwait(false);

        async ValueTask EmitAsync(string text, bool last = false)
        {
            if ((text.Length == 0 && !(last && rawPending > 0)) || !await credits.TakeAsync().ConfigureAwait(false))
                return;
            poster.Post(new ChildOutput(key, stream, Utf8.GetBytes(text)) { RawBytes = rawPending });
            rawPending = 0;
        }
    }

    private static void Signal(int pid, TimeSpan grace) =>
        _ = Task.Run(() =>
        {
            try
            {
                ProcessLauncher.KillTree(pid, grace);
            }
            catch (Exception ex) when (ex is not OutOfMemoryException) { }
        });

    private sealed record Running(ChildProcess Process, OutputCredits Credits);

    private sealed record Drain(Task<int> Exit, TimeSpan Grace)
    {
        /// <summary>Returns the time that the read kept the pipe waiting after the exit.</summary>
        public async ValueTask<TimeSpan> WaitAsync(Task read, TimeSpan waited)
        {
            if (await Task.WhenAny(read, Exit).ConfigureAwait(false) == read || read.IsCompleted)
                return TimeSpan.Zero;
            var started = Stopwatch.GetTimestamp();
            var left = Grace - waited;
            await Task.WhenAny(read, Task.Delay(left > TimeSpan.Zero ? left : TimeSpan.Zero)).ConfigureAwait(false);
            return Stopwatch.GetElapsedTime(started);
        }
    }

    private sealed class OutputCredits
    {
        private readonly SemaphoreSlim _free = new(OutputWindow);
        private readonly CancellationTokenSource _killed = new();

        public async ValueTask<bool> TakeAsync()
        {
            if (_killed.IsCancellationRequested)
                return false;
            try
            {
                await _free.WaitAsync(_killed.Token).ConfigureAwait(false);
                return true;
            }
            catch (OperationCanceledException)
            {
                return false;
            }
        }

        public void Give() => _free.Release();

        public void Cancel() => _killed.Cancel();
    }
}
