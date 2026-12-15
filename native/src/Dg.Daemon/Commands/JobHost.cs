using System.Collections.Immutable;
using System.Runtime.InteropServices;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Commands;

/// <summary>The scheduled_jobs rows of daemon.db that the job verbs read and delete.</summary>
public interface IJobStore : IDisposable
{
    StoredJob? JobByLabel(string label);

    ImmutableArray<StoredJob> UnmovedJobs();

    bool DeleteJob(string id);
}

/// <summary>The seams of the job verbs.</summary>
public sealed class JobHost
{
    public required LifecycleHost Lifecycle { get; init; }

    public required ILoopbackHttp Loopback { get; init; }

    public required Func<IJobStore> OpenStore { get; init; }

    public required Func<bool> StoreAvailable { get; init; }

    public required Func<bool> IsTerminal { get; init; }

    public required Func<string, CancellationToken, ValueTask<string?>> ReadLine { get; init; }

    public required Func<Action, IDisposable> OnInterrupt { get; init; }

    public required Func<TimeSpan, CancellationToken, Task> Delay { get; init; }

    public required TimeZoneInfo Zone { get; init; }

    public Job.IPrompter Prompter { get; init; } = Job.StreamPrompter.System();

    public ISourceProcesses? Processes { get; init; }

    public Job.ISignalSource? Signals { get; init; }

    public Job.ChildRegistry Children { get; init; } = new();

    public Func<Stream> Stdin { get; init; } = Console.OpenStandardInput;

    public Action<Job.SourcePhase> OnPhase { get; init; } = _ => { };

    public Action<int> Exit { get; init; } = Environment.Exit;

    /// <summary>The folder a relative source path resolves against.</summary>
    public string Cwd { get; init; } = Environment.CurrentDirectory;

    public ISourceProcesses SourceProcesses => Processes ?? new SystemSourceProcesses(Children);

    public Job.ISignalSource SignalSource => Signals ?? new Job.SystemSignals(Lifecycle.Platform);

    public DgPaths Paths => Lifecycle.Paths;

    public DateTimeOffset Now => Lifecycle.Time.GetUtcNow();

    public void Say(string line) => Lifecycle.Say(line);

    public void Warn(string line)
    {
        Lifecycle.Error.WriteLine(line);
        Lifecycle.Error.Flush();
    }

    public static JobHost System(LifecycleHost lifecycle)
    {
        ArgumentNullException.ThrowIfNull(lifecycle);
        return new JobHost
        {
            Lifecycle = lifecycle,
            Loopback = LoopbackHttp.Shared,
            OpenStore = () => SystemJobStore.Open(lifecycle),
            StoreAvailable = SystemJobStore.Available,
            IsTerminal = () => !Console.IsInputRedirected && !Console.IsErrorRedirected,
            ReadLine = ReadLineAsync,
            OnInterrupt = Interrupt,
            Delay = (wait, ct) => Task.Delay(wait, lifecycle.Time, ct),
            Zone = TimeZoneInfo.Local,
        };
    }

    private static ValueTask<string?> ReadLineAsync(string question, CancellationToken ct)
    {
        Console.Error.Write(question);
        Console.Error.Flush();
        return ValueTask.FromResult(Console.In.ReadLine());
    }

    private static IDisposable Interrupt(Action stop)
    {
        if (OperatingSystem.IsWindows())
        {
            ConsoleCancelEventHandler handler = (_, e) =>
            {
                e.Cancel = true;
                stop();
            };
            Console.CancelKeyPress += handler;
            return new Unhook(() => Console.CancelKeyPress -= handler);
        }
        return PosixSignalRegistration.Create(
            PosixSignal.SIGINT,
            context =>
            {
                context.Cancel = true;
                stop();
            }
        );
    }

    private sealed class Unhook(Action undo) : IDisposable
    {
        public void Dispose() => undo();
    }
}

internal sealed class SystemJobStore(StoreInterpreter store) : IJobStore
{
    public static bool Available()
    {
        try
        {
            using var connection = new SqliteConnection("Data Source=:memory:");
            connection.Open();
            return true;
        }
        catch (Exception ex) when (ex is DllNotFoundException or TypeInitializationException or EntryPointNotFoundException or BadImageFormatException)
        {
            return false;
        }
    }

    public static IJobStore Open(LifecycleHost host)
    {
        var outcome = StoreBootstrap.Open(host.Paths, new StoreSeams(host.Env));
        switch (outcome)
        {
            case StoreOpened opened:
                foreach (var warning in opened.Warnings)
                {
                    host.Error.WriteLine($"dg daemon: {warning}");
                    host.Error.Flush();
                }
                return new SystemJobStore(opened.Interpreter);
            case StoreBlocked blocked:
                throw new DaemonCliException(blocked.Text);
            case StoreNeedsBunMigration stale:
                throw new DaemonCliException(
                    $"{host.Paths.DbPath} is at schema version {stale.UserVersion}; run dg daemon start once to migrate it"
                );
            default:
                throw new InvalidOperationException("unknown store open outcome");
        }
    }

    public StoredJob? JobByLabel(string label) => store.JobByLabel(label);

    public ImmutableArray<StoredJob> UnmovedJobs() => store.UnmovedJobs();

    public bool DeleteJob(string id) => store.DeleteJob(id);

    public void Dispose() => store.Dispose();
}
