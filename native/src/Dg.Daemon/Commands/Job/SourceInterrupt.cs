using System.Runtime.InteropServices;
using Dg.Core.Process;
using Dg.Core.Daemon;

namespace Dg.Daemon.Commands.Job;

/// <summary>A child of a source verb that an interrupt kills: git or a build.</summary>
public interface IChildHandle
{
    Task Exited { get; }

    void Kill();
}

/// <summary>The live children of one source verb, as activeChildren of job-source.ts.</summary>
public sealed class ChildRegistry
{
    private readonly Lock _gate = new();
    private readonly List<IChildHandle> _live = [];

    public IDisposable Add(IChildHandle child)
    {
        ArgumentNullException.ThrowIfNull(child);
        lock (_gate)
            _live.Add(child);
        return new Removal(this, child);
    }

    public IReadOnlyList<IChildHandle> Live
    {
        get
        {
            lock (_gate)
                return [.. _live];
        }
    }

    private sealed class Removal(ChildRegistry owner, IChildHandle child) : IDisposable
    {
        public void Dispose()
        {
            lock (owner._gate)
                owner._live.Remove(child);
        }
    }
}

/// <summary>The signals that stop a source verb.</summary>
public interface ISignalSource
{
    IDisposable Register(Func<PosixSignal, ValueTask> onSignal);
}

/// <summary>The PosixSignalRegistration source; a handler runs to its end before the signal returns.</summary>
public sealed class SystemSignals(string platform) : ISignalSource
{
    public IDisposable Register(Func<PosixSignal, ValueTask> onSignal)
    {
        ArgumentNullException.ThrowIfNull(onSignal);
        var registrations = new List<PosixSignalRegistration>();
        foreach (var signal in SourceInterrupt.SignalsFor(platform))
        {
            registrations.Add(
                PosixSignalRegistration.Create(
                    signal,
                    context =>
                    {
                        context.Cancel = true;
                        onSignal(context.Signal).AsTask().GetAwaiter().GetResult();
                    }
                )
            );
        }
        return new Registrations(registrations);
    }

    private sealed class Registrations(List<PosixSignalRegistration> items) : IDisposable
    {
        public void Dispose()
        {
            foreach (var item in items)
                item.Dispose();
        }
    }
}

public enum SourcePhase
{
    Clone,
    Build,
    CommitWritten,
    EntriesWritten,
}

/// <summary>The exit code of a stopped source verb and the undo steps that failed.</summary>
public sealed record InterruptStop(int Code, IReadOnlyList<string> Failures);

/// <summary>onInterrupt of job-source.ts: kill each live child, wait up to ChildExitWait, run the undo list once.</summary>
public sealed class SourceInterrupt(Func<IEnumerable<IChildHandle>> children, Func<IReadOnlyList<string>> undo, Func<TimeSpan, CancellationToken, Task> delay)
{
    public static readonly TimeSpan ChildExitWait = TimeSpan.FromMilliseconds(2000);

    private int _stopping;

    public bool Stopping => Volatile.Read(ref _stopping) == 1;

    public static int ExitCodeOf(PosixSignal signal) =>
        signal switch
        {
            PosixSignal.SIGINT => 130,
            PosixSignal.SIGTERM => 143,
            PosixSignal.SIGHUP => 129,
            _ => throw new ArgumentOutOfRangeException(nameof(signal)),
        };

    public static PosixSignal[] SignalsFor(string platform) =>
        platform == "win32" ? [PosixSignal.SIGINT, PosixSignal.SIGTERM] : [PosixSignal.SIGINT, PosixSignal.SIGTERM, PosixSignal.SIGHUP];

    /// <summary>The exit code and undo failures of the first signal; null for every later one.</summary>
    public async Task<InterruptStop?> OnSignalAsync(PosixSignal signal)
    {
        if (Interlocked.Exchange(ref _stopping, 1) == 1)
            return null;
        var live = children().ToArray();
        foreach (var child in live)
        {
            try
            {
                child.Kill();
            }
            catch (Exception failure) when (failure is InvalidOperationException or System.ComponentModel.Win32Exception or ProcessLaunchException) { }
        }
        if (live.Length > 0)
        {
            using var stop = new CancellationTokenSource();
            await Task.WhenAny(Task.WhenAll(live.Select(child => child.Exited)), delay(ChildExitWait, stop.Token)).ConfigureAwait(false);
            await stop.CancelAsync().ConfigureAwait(false);
        }
        IReadOnlyList<string> failures;
        try
        {
            failures = undo();
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            failures = [ErrorText.Describe(failure)];
        }
        return new InterruptStop(ExitCodeOf(signal), failures);
    }
}
