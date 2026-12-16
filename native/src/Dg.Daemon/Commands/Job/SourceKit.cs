using System.Collections.Immutable;
using System.Runtime.InteropServices;
using Dg.Core.Daemon;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Paths;
using Dg.Daemon.Config;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Commands.Job;

/// <summary>The config and the named source registry, read together.</summary>
public sealed record SourceState(JsValue Config, IReadOnlyDictionary<string, SourceRecord> Registry);

/// <summary>The undo list of one source verb; the interrupt runs what it holds at that moment.</summary>
public sealed class UndoList
{
    private readonly Lock _gate = new();
    private ImmutableArray<UndoRecord> _records = [];
    private bool _closed;
    private bool _disarmed;

    /// <summary>Runs the list once and refuses every later write, so no write lands after the undo; gives the failures.</summary>
    public IReadOnlyList<string> Run()
    {
        lock (_gate)
        {
            _closed = true;
            return _disarmed ? [] : SourceRollback.Run(Records);
        }
    }

    /// <summary>A later Run undoes nothing: the verb committed, or its failure path already restored the files.</summary>
    public void Disarm()
    {
        lock (_gate)
            _disarmed = true;
    }

    /// <summary>One commit write; it never runs after Run.</summary>
    public void Write(Action write)
    {
        ArgumentNullException.ThrowIfNull(write);
        lock (_gate)
        {
            if (_closed)
                throw new OperationCanceledException("the source verb was interrupted");
            write();
        }
    }

    public ImmutableArray<UndoRecord> Records => ImmutableInterlocked.InterlockedCompareExchange(ref _records, _records, _records);

    public void Add(UndoRecord record) => ImmutableInterlocked.Update(ref _records, list => list.Add(record));

    public void Prepend(IEnumerable<UndoRecord> records) => ImmutableInterlocked.Update(ref _records, list => list.InsertRange(0, records));
}

/// <summary>Runs a source verb body under the interrupt gate: a signal kills the children, runs the undo list and exits.</summary>
public sealed class InterruptScope : IDisposable
{
    private readonly JobHost _host;
    private readonly string _prefix;
    private readonly Func<string> _kept;
    private readonly SourceInterrupt _gate;
    private readonly TaskCompletionSource _exited = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly IDisposable _registration;

    public InterruptScope(JobHost host, string prefix, UndoList undo, Func<string> kept)
        : this(host, prefix, undo.Run, kept) { }

    /// <summary>The undo gives its failures; kept gives the tail of the failure line after the undo ran.</summary>
    public InterruptScope(JobHost host, string prefix, Func<IReadOnlyList<string>> undo, Func<string> kept)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(prefix);
        ArgumentNullException.ThrowIfNull(undo);
        ArgumentNullException.ThrowIfNull(kept);
        _host = host;
        _prefix = prefix;
        _kept = kept;
        _gate = new SourceInterrupt(() => host.Children.Live, undo, host.Delay);
        _registration = host.SignalSource.Register(OnSignalAsync);
    }

    public bool Stopping => _gate.Stopping;

    /// <summary>Completes once the first signal has called Exit, which on a real host never returns.</summary>
    public Task Exited => _exited.Task;

    private async ValueTask OnSignalAsync(PosixSignal signal)
    {
        if (await _gate.OnSignalAsync(signal).ConfigureAwait(false) is not { } stopped)
            return;
        try
        {
            if (stopped.Failures.Count > 0)
                _host.Warn($"{_prefix} interrupted; {SourceRollback.FailureText(stopped.Failures, _host.Paths, _kept())}");
            _host.Exit(stopped.Code);
        }
        finally
        {
            _exited.TrySetResult();
        }
    }

    public void Dispose() => _registration.Dispose();
}

/// <summary>The shared kit of job-source.ts: readState, alreadyAdded, stateFoldersOf, ensureStateFolder and commitToDisk.</summary>
public static class SourceKit
{
    public const string AddPrefix = "job add:";
    public const string UpdatePrefix = "job update:";
    public const string ConsentQuestion = "Add these jobs? [y/N]";

    public static SourceState ReadState(JobHost host)
    {
        ArgumentNullException.ThrowIfNull(host);
        return JobSupport.Guard(() => new SourceState(ConfigStore.ReadStrict(host.Paths.DaemonConfigPath), JobSources.ReadNamedSources(JobSourceRecords.PathsOf(host))));
    }

    public static ImmutableArray<string> JobsOf(SourceRecord record) =>
        record switch
        {
            GitSourceRecord git => git.Jobs,
            PathSourceRecord path => path.Jobs,
            _ => [],
        };

    public static DaemonCliException AlreadyAdded(string source, SourceRecord record) =>
        SourceUrls.Stop(
            $"source \"{source}\" is already added from {(record is GitSourceRecord git ? SourceUrls.DisplayUrl(git.Url) : ((PathSourceRecord)record).Path)} — run dg job update {JobsOf(record)[0]}"
        );

    public static Dictionary<string, string> StateFoldersOf(JobHost host, IEnumerable<string> names)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(names);
        var folders = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var name in names)
        {
            var dir = JobNames.JobStateDir(host.Paths.JobStateRoot, name);
            if (Path.Exists(dir))
                folders[name] = dir;
        }
        return folders;
    }

    public static void EnsureStateFolder(string dir, string prefix)
    {
        if (File.Exists(dir) || (Path.Exists(dir) && !Directory.Exists(dir)))
            throw SourceUrls.Stop($"{dir} already exists and is not a folder — remove it, then run the command again", prefix);
        PrivateFile.EnsureDirectory(dir);
    }

    public static GitContext GitContextOf(JobHost host, string prefix = AddPrefix)
    {
        ArgumentNullException.ThrowIfNull(host);
        return new GitContext(host.SourceProcesses, host.Lifecycle.Env, host.Prompter.IsTerminal) { Prefix = prefix };
    }

    public static Func<string, string> Resolver(JobHost host, string prefix) => name => JobSupport.ResolveExecutable(host, name, prefix);

    public static string? Which(JobHost host, string name)
    {
        ArgumentNullException.ThrowIfNull(host);
        return ExecutableLookup.Which(name, host.Lifecycle.Env);
    }

    public static void RefuseMissingRequires(JobHost host, ImmutableArray<string> requires, string prefix)
    {
        var missing = requires.Where(name => Which(host, name) is null).ToArray();
        if (missing.Length > 0)
            throw SourceUrls.Stop($"required executable(s) do not resolve on PATH: {string.Join(", ", missing)}", prefix);
    }

    public static Dg.Core.Process.ProcessStart BuildStart(JobHost host, IReadOnlyList<string> argv, string cwd) =>
        new(argv[0], [.. argv.Skip(1)]) { Cwd = cwd, Environment = host.Lifecycle.Env, Stdin = Dg.Core.Process.StdinMode.Inherit, Stdout = Dg.Core.Process.OutputMode.Inherit, Stderr = Dg.Core.Process.OutputMode.Inherit };

    public static DeclarationContext ContextOf(JobHost host, string source, string dir) => new(source, dir, host.Paths.JobStateRoot);

    public static void CommitToDisk(JobHost host, string source, SourceRecord record, ImmutableArray<DeclaredJob> jobs, UndoList? undo)
    {
        ArgumentNullException.ThrowIfNull(host);
        ArgumentNullException.ThrowIfNull(record);
        var paths = JobSourceRecords.PathsOf(host);
        var config = JobSupport.ReadTable(host);
        JobSupport.RequireMigrated(config);
        var registry = JobSupport.Guard(() => JobSources.ReadNamedSources(paths));
        if (registry.TryGetValue(source, out var existing))
            throw AlreadyAdded(source, existing);
        foreach (var (name, _) in jobs)
        {
            if (JobSupport.IsInTable(config, name))
                throw SourceUrls.Stop($"a job named \"{name}\" already exists");
        }
        JobEntryFlags.AssertPrefixFree(source, config, registry.Keys, AddPrefix);
        UndoRecord[] restores = [RestoreFile.Snapshot(host.Paths.DaemonConfigPath), RestoreFile.Snapshot(host.Paths.JobSourcesPath)];
        var created = new List<UndoRecord>();
        foreach (var (name, _) in jobs)
        {
            var dir = JobNames.JobStateDir(host.Paths.JobStateRoot, name);
            if (!Path.Exists(dir))
                created.Add(new RemoveTree(host.Paths.JobStateRoot, dir));
        }
        undo?.Prepend([.. restores, .. created]);
        try
        {
            void Step(Action write)
            {
                if (undo is null)
                    write();
                else
                    undo.Write(write);
            }
            JobSupport.Guard(() =>
            {
                Step(() => JobSources.WriteSource(paths, source, record));
                foreach (var (name, entry) in jobs)
                    Step(() => ConfigStore.WriteJobEntry(host.Paths.DaemonConfigPath, name, entry));
                foreach (var (name, _) in jobs)
                    Step(() => EnsureStateFolder(JobNames.JobStateDir(host.Paths.JobStateRoot, name), AddPrefix));
                host.OnPhase(SourcePhase.CommitWritten);
                undo?.Write(undo.Disarm);
            });
        }
        catch (Exception failure) when (failure is not OutOfMemoryException)
        {
            SourceRollback.RollBack(failure, [.. restores, .. created], host.Paths, source, record is GitSourceRecord ? null : "");
        }
    }

    public static string Stem(string path)
    {
        var name = Path.GetFileName(path.TrimEnd('/'));
        var ext = ExtName(name);
        return ext.Length > 0 && name.Length > ext.Length ? name[..^ext.Length] : name;
    }

    /// <summary>Node path.extname of a base name.</summary>
    public static string ExtName(string name)
    {
        var dot = name.LastIndexOf('.');
        return dot <= 0 ? "" : name[dot..];
    }
}
