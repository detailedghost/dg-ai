using System.Collections.Concurrent;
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

    private const int ChunkBytes = 64 * 1024;

    private static readonly UTF8Encoding Utf8 = new(false);

    private readonly ConcurrentDictionary<string, Running> _running = new(StringComparer.Ordinal);

    public bool Handles(IDaemonEffect effect) => effect is StartChild or KillChild or AckChildOutput;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        ArgumentNullException.ThrowIfNull(poster);
        switch (effect)
        {
            case StartChild start:
                Start(start, poster);
                return null;
            case KillChild kill:
                if (_running.TryGetValue(kill.Key, out var killed))
                {
                    killed.Credits.Cancel();
                    Signal(killed.Process.Pid, TimeSpan.FromMilliseconds(kill.GraceMs));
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
            child.Dispose();
            throw new InvalidOperationException($"a child with the key {start.Key} is already running");
        }
        var values = new string[start.Values.Count];
        for (var i = 0; i < values.Length; i++)
            values[i] = start.Values[i].Reveal();
        _ = Task.Run(() => WatchAsync(start.Key, running, values, poster));
    }

    internal static string Resolve(ProcessStart start)
    {
        var program = start.Program;
        var resolved =
            Path.GetFileName(program).Length != program.Length
                ? ExecutableLookup.Which(Path.GetFullPath(Path.Combine(start.Cwd ?? Environment.CurrentDirectory, program)))
            : start.Environment is { } env && env.ContainsKey("PATH") ? ExecutableLookup.Which(program, env)
            : ExecutableLookup.Which(program);
        return Path.GetFullPath(resolved ?? throw new ProcessLaunchException($"cannot find executable {program}"));
    }

    private async Task WatchAsync(string key, Running running, string[] values, IMessagePoster poster)
    {
        var child = running.Process;
        var exitCode = -1;
        try
        {
            await Task.WhenAll(
                    PumpAsync(child.Stdout, key, ChildStream.Stdout, values, running.Credits, poster),
                    PumpAsync(child.Stderr, key, ChildStream.Stderr, values, running.Credits, poster)
                )
                .ConfigureAwait(false);
            exitCode = await child.WaitForExitAsync(CancellationToken.None).ConfigureAwait(false);
        }
        finally
        {
            _running.TryRemove(key, out _);
            if (!OperatingSystem.IsWindows())
                Signal(child.Pid, TimeSpan.FromMilliseconds(DefaultGraceMs));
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
        IMessagePoster poster
    )
    {
        var scrubber = new StreamScrubber(values);
        var decoder = Utf8.GetDecoder();
        var bytes = new byte[ChunkBytes];
        var chars = new char[Utf8.GetMaxCharCount(ChunkBytes)];
        try
        {
            while (true)
            {
                var read = await source.ReadAsync(bytes).ConfigureAwait(false);
                if (read == 0)
                    break;
                var count = decoder.GetChars(bytes, 0, read, chars, 0, flush: false);
                await EmitAsync(scrubber.Push(new string(chars, 0, count))).ConfigureAwait(false);
            }
        }
        catch (Exception ex) when (ex is IOException or ObjectDisposedException) { }
        var tail = decoder.GetChars([], 0, 0, chars, 0, flush: true);
        await EmitAsync(scrubber.Push(new string(chars, 0, tail)) + scrubber.Flush()).ConfigureAwait(false);

        async ValueTask EmitAsync(string text)
        {
            if (text.Length > 0 && await credits.TakeAsync().ConfigureAwait(false))
                poster.Post(new ChildOutput(key, stream, Utf8.GetBytes(text)));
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
