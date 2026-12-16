using System.Diagnostics;
using System.Runtime.InteropServices;
using System.Text;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Commands;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Commands.Job;

internal sealed class ExitRequested(int code) : Exception($"exit {code}")
{
    public int Code { get; } = code;
}

internal sealed class FakeSignals : ISignalSource
{
    private Func<PosixSignal, ValueTask>? _handler;

    public IDisposable Register(Func<PosixSignal, ValueTask> onSignal)
    {
        _handler = onSignal;
        return new Unregister(this);
    }

    public bool Registered => _handler is not null;

    public ValueTask RaiseAsync(PosixSignal signal) => _handler?.Invoke(signal) ?? ValueTask.CompletedTask;

    private sealed class Unregister(FakeSignals owner) : IDisposable
    {
        public void Dispose() => owner._handler = null;
    }
}

internal sealed class FakeChildHandle : IChildHandle
{
    private readonly TaskCompletionSource _exited = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public Task Exited => _exited.Task;

    public void Kill() => _exited.TrySetResult();
}

internal sealed class PhaseProcesses(ISourceProcesses inner, ChildRegistry registry, string? blockGit = null, bool blockBuild = false) : ISourceProcesses
{
    private readonly TaskCompletionSource _blocked = new(TaskCreationOptions.RunContinuationsAsynchronously);

    public Task Blocked => _blocked.Task;

    public List<ProcessStart> Git { get; } = [];

    public List<ProcessStart> Builds { get; } = [];

    public List<string> Events { get; } = [];

    public async ValueTask<GitResult> RunGitAsync(ProcessStart start, CancellationToken ct)
    {
        Git.Add(start);
        var verb = start.Arguments.Skip(SourceGit.Safe.Length + SourceGit.Hardened.Length).FirstOrDefault();
        Events.Add($"git {verb}");
        if (verb == blockGit)
        {
            var child = new FakeChildHandle();
            using var registration = registry.Add(child);
            _blocked.TrySetResult();
            await child.Exited.ConfigureAwait(false);
            return new GitResult(143, "", "killed");
        }
        return await inner.RunGitAsync(start, ct).ConfigureAwait(false);
    }

    public async ValueTask<int> RunBuildAsync(ProcessStart start, CancellationToken ct)
    {
        Builds.Add(start);
        Events.Add("build");
        if (!blockBuild)
            return await inner.RunBuildAsync(start, ct).ConfigureAwait(false);
        var child = new FakeChildHandle();
        using var registration = registry.Add(child);
        _blocked.TrySetResult();
        await child.Exited.ConfigureAwait(false);
        return 143;
    }
}

internal sealed class CloneGateProcesses(ISourceProcesses inner) : ISourceProcesses
{
    private readonly TaskCompletionSource _reached = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private readonly TaskCompletionSource _open = new(TaskCreationOptions.RunContinuationsAsynchronously);
    private int _clones;

    public Task Reached => _reached.Task;

    public int Clones => Volatile.Read(ref _clones);

    public void Open() => _open.TrySetResult();

    public async ValueTask<GitResult> RunGitAsync(ProcessStart start, CancellationToken ct)
    {
        var verb = start.Arguments.Skip(SourceGit.Safe.Length + SourceGit.Hardened.Length).FirstOrDefault();
        if (verb == "clone" && Interlocked.Increment(ref _clones) == 1)
        {
            _reached.TrySetResult();
            await _open.Task.WaitAsync(ct).ConfigureAwait(false);
        }
        return await inner.RunGitAsync(start, ct).ConfigureAwait(false);
    }

    public ValueTask<int> RunBuildAsync(ProcessStart start, CancellationToken ct) => inner.RunBuildAsync(start, ct);
}

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
internal sealed class SourceRig : IDisposable
{
    public SourceRig(string? sharedHome = null)
    {
        Lifecycle = new LifecycleRig();
        if (sharedHome is not null)
            Lifecycle.UseDgHome(sharedHome);
        Lifecycle.Env["PATH"] = Environment.GetEnvironmentVariable("PATH");
        Lifecycle.Env["GIT_CONFIG_GLOBAL"] = "/dev/null";
        Lifecycle.Env["GIT_CONFIG_NOSYSTEM"] = "1";
        Registry = new ChildRegistry();
        Processes = new SystemSourceProcesses(Registry);
        Directory.CreateDirectory(Lifecycle.Paths.DaemonDir);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(Lifecycle.Paths.DaemonDir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        if (!File.Exists(Lifecycle.Paths.DaemonConfigPath))
            File.WriteAllText(Lifecycle.Paths.DaemonConfigPath, "{\"jobsVersion\":2,\"jobs\":{}}");
    }

    public LifecycleRig Lifecycle { get; }

    public ScriptedPrompter Prompter { get; } = new() { Terminal = false };

    public FakeSignals Signals { get; } = new();

    public ChildRegistry Registry { get; }

    public ISourceProcesses Processes { get; set; }

    public List<int> Exits { get; } = [];

    public bool ThrowOnExit { get; set; } = true;

    public bool StoreAvailable { get; set; } = true;

    public bool? HostTerminal { get; set; }

    public Action<SourcePhase>? OnPhase { get; set; }

    public string DgHome => Lifecycle.Env["DG_HOME"]!;

    public string ConfigText => File.ReadAllText(Lifecycle.Paths.DaemonConfigPath);

    public string SourcesText => File.Exists(Lifecycle.Paths.JobSourcesPath) ? File.ReadAllText(Lifecycle.Paths.JobSourcesPath) : "";

    public string Stdout => Lifecycle.Stdout;

    public string Stderr => Lifecycle.Stderr;

    public JobHost Host =>
        new()
        {
            Lifecycle = Lifecycle.Host,
            Loopback = new Dg.Core.Daemon.LoopbackHttp(),
            OpenStore = () => throw new InvalidOperationException("no store in a source test"),
            StoreAvailable = () => StoreAvailable,
            IsTerminal = () => HostTerminal ?? Prompter.IsTerminal,
            ReadLine = (question, ct) => Prompter.ReadLineAsync(question, ct),
            OnInterrupt = _ => new MemoryStream(),
            Delay = (_, _) => Task.CompletedTask,
            Zone = TimeZoneInfo.Utc,
            Cwd = Lifecycle.HomeDir,
            Prompter = Prompter,
            Processes = Processes,
            Stdin = () => new MemoryStream(Encoding.UTF8.GetBytes(Prompter.Stdin ?? "")),
            Signals = Signals,
            Children = Registry,
            OnPhase = phase => OnPhase?.Invoke(phase),
            Exit = code =>
            {
                Exits.Add(code);
                if (ThrowOnExit)
                    throw new ExitRequested(code);
            },
        };

    public Task<int> RunAsync(params string[] argv) => Lifecycle.RunWithAsync(handlers => JobVerbs.Register(handlers, () => Host), argv);

    public void Dispose() => Lifecycle.Dispose();
}

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
internal sealed class GitRepo : IDisposable
{
    public static readonly string[] Fixed =
    [
        "GIT_AUTHOR_NAME=bot", "GIT_AUTHOR_EMAIL=bot@example.invalid", "GIT_AUTHOR_DATE=2026-01-01T00:00:00Z",
        "GIT_COMMITTER_NAME=bot", "GIT_COMMITTER_EMAIL=bot@example.invalid", "GIT_COMMITTER_DATE=2026-01-01T00:00:00Z",
        "GIT_CONFIG_GLOBAL=/dev/null", "GIT_CONFIG_NOSYSTEM=1",
    ];

    private int _commits;

    private GitRepo(string dir) => Dir = dir;

    public string Dir { get; }

    public string Url => $"file://{Dir}";

    public static bool Available => ExecutableLookup.Which("git") is not null;

    public static GitRepo Create(string dgJson, IReadOnlyDictionary<string, string>? files = null)
    {
        var repo = new GitRepo(Directory.CreateTempSubdirectory("dg-repo-").FullName);
        Run(repo.Dir, "init", "-b", "main");
        repo.Commit(dgJson, files);
        return repo;
    }

    public static string Declaration(string job = "bot", string extra = "") =>
        "{\"jobs\":{\"" + job + "\":{\"argv\":[\"./bin/run\"],\"continuous\":true}}" + extra + "}";

    public static IReadOnlyDictionary<string, string> RunScript => new Dictionary<string, string> { ["bin/run"] = "#!/bin/sh\nexec sleep 600\n" };

    public string Commit(string dgJson, IReadOnlyDictionary<string, string>? files = null)
    {
        foreach (var (path, text) in files ?? RunScript)
        {
            var target = Path.Combine(Dir, path);
            Directory.CreateDirectory(Path.GetDirectoryName(target)!);
            File.WriteAllText(target, text);
            File.SetUnixFileMode(target, (UnixFileMode)Convert.ToInt32("755", 8));
        }
        File.WriteAllText(Path.Combine(Dir, "package.json"), $$"""{"name":"fixture","dg":{{dgJson}}}""");
        File.WriteAllText(Path.Combine(Dir, ".stamp"), (_commits++).ToString(System.Globalization.CultureInfo.InvariantCulture));
        Run(Dir, "add", "-A");
        Run(Dir, "commit", "-m", "fixture");
        return Head;
    }

    public static GitRepo CreateWithPackageSymlink()
    {
        var repo = new GitRepo(Directory.CreateTempSubdirectory("dg-repo-").FullName);
        Run(repo.Dir, "init", "-b", "main");
        File.WriteAllText(Path.Combine(repo.Dir, "real.json"), $$"""{"dg":{{Declaration()}}}""");
        File.CreateSymbolicLink(Path.Combine(repo.Dir, "package.json"), "real.json");
        Run(repo.Dir, "add", "-A");
        Run(repo.Dir, "commit", "-m", "fixture");
        return repo;
    }

    public string Head => Run(Dir, "rev-parse", "HEAD");

    public string Tree => Run(Dir, "rev-parse", "HEAD^{tree}");

    public static string Run(string cwd, params string[] args)
    {
        var info = new ProcessStartInfo("git") { WorkingDirectory = cwd, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in args)
            info.ArgumentList.Add(arg);
        info.Environment.Clear();
        info.Environment["PATH"] = Environment.GetEnvironmentVariable("PATH");
        foreach (var pair in Fixed)
        {
            var at = pair.IndexOf('=', StringComparison.Ordinal);
            info.Environment[pair[..at]] = pair[(at + 1)..];
        }
        using var process = Process.Start(info)!;
        var stdout = process.StandardOutput.ReadToEnd();
        var stderr = process.StandardError.ReadToEnd();
        process.WaitForExit();
        return process.ExitCode == 0 ? stdout.Trim() : throw new InvalidOperationException($"git {string.Join(' ', args)} failed: {stderr}");
    }

    public void Dispose() => Directory.Delete(Dir, recursive: true);
}
