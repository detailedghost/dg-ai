using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Core.Process;
using Dg.Daemon.Autostart;
using Dg.Daemon.Commands;
using Dg.Core.Cli;
using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon.Tests.Commands;

internal sealed class FakeControl : IProcessControl
{
    public HashSet<int> Alive { get; } = [];

    public List<(int Pid, ProcessSignal Signal)> Sent { get; } = [];

    public List<(int Pid, bool Tree)> Taskkills { get; } = [];

    public Func<int, ProcessSignal, SignalResult?>? OnSend { get; set; }

    public List<string>? Log { get; set; }

    public SignalResult Send(int pid, ProcessSignal signal)
    {
        Sent.Add((pid, signal));
        if (signal != ProcessSignal.Probe)
            Log?.Add($"kill {pid} {signal}");
        if (OnSend?.Invoke(pid, signal) is { } scripted)
            return scripted;
        return Alive.Contains(Math.Abs(pid)) ? SignalResult.Delivered : SignalResult.NoSuchProcess;
    }

    public void Taskkill(int pid, bool tree)
    {
        Taskkills.Add((pid, tree));
        Log?.Add($"taskkill {pid} {tree}");
        Alive.Remove(pid);
    }

    public IReadOnlyList<(int Pid, ProcessSignal Signal)> Signals => [.. Sent.Where(call => call.Signal != ProcessSignal.Probe)];
}

internal sealed class FakeRunner : IAutostartRunner
{
    public List<string[]> Ran { get; } = [];

    public List<string>? Log { get; set; }

    public Func<string[], RunResult> Reply { get; set; } = _ => new RunResult(0, "", "");

    public ValueTask<RunResult> RunAsync(IReadOnlyList<string> argv, CancellationToken ct)
    {
        var words = argv.ToArray();
        Ran.Add(words);
        Log?.Add($"run {string.Join(' ', words)}");
        return ValueTask.FromResult(Reply(words));
    }
}

internal sealed class HookedStream : MemoryStream
{
    public Action<string>? OnWrite { get; set; }

    public override void Write(byte[] buffer, int offset, int count)
    {
        base.Write(buffer, offset, count);
        OnWrite?.Invoke(Encoding.UTF8.GetString(buffer, offset, count));
    }

    public override void Write(ReadOnlySpan<byte> buffer)
    {
        base.Write(buffer);
        OnWrite?.Invoke(Encoding.UTF8.GetString(buffer));
    }
}

internal sealed class LifecycleRig : IDisposable
{
    public const string Instance = "instance-1";

    private readonly HookedStream _out = new();
    private readonly MemoryStream _err = new();

    public LifecycleRig(string platform = "linux")
    {
        Platform = platform;
        Root = Directory.CreateTempSubdirectory("dg-lifecycle-").FullName;
        var home = Path.Combine(Root, "home");
        Directory.CreateDirectory(home);
        Env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = home,
            ["DG_HOME"] = Path.Combine(Root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(home, ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(home, ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(home, ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(home, ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(Root, "run"),
            ["DG_BUILD_VERSION"] = "9.9.9-fixture",
            ["DG_DAEMON_NATIVE"] = "1",
        };
        Paths = DgPaths.Resolve(Seams).GetOrThrow();
        Time = new ManualTimeProvider(new DateTimeOffset(2026, 12, 14, 8, 0, 0, TimeSpan.Zero));
        Control.Log = Events;
        Runner.Log = Events;
    }

    public List<string> Events { get; } = [];

    public Action<string>? OnStdout
    {
        set => _out.OnWrite = value;
    }

    public static string PlatformOf(AutostartKind kind) =>
        kind switch
        {
            AutostartKind.Systemd => "linux",
            AutostartKind.Launchd => "darwin",
            _ => "win32",
        };

    public string WriteLoginUnit(AutostartKind kind, IReadOnlyDictionary<string, string>? xdg = null)
    {
        if (kind == AutostartKind.Task)
            Env.Remove("DG_HOME");
        var spec = new AutostartSpec
        {
            Name = LoginUnit.Name,
            Argv = [SelfPath, "daemon", "serve"],
            DgHome = Env.GetValueOrDefault("DG_HOME"),
            LogPath = Path.Combine(Paths.LogDir, "dg-daemon-autostart.log"),
        };
        var path = LoginUnit.Location(Host)!.Value.Path;
        LoginUnit.WriteFile(path, LoginUnit.Payload(kind, spec, xdg ?? LoginUnit.Xdg(Host)));
        return path;
    }

    public static bool IsManagerStart(string[] argv) => argv is [_, "--user", "restart", _] or [_, "kickstart", ..] or [_, "/Run", ..];

    public void StartDaemonOnManagerStart(StubDaemon daemon, string instanceId = "fresh")
    {
        Runner.Reply = argv =>
        {
            if (IsManagerStart(argv))
                WritePidFile(HandleOn(daemon.Port, 5555, instanceId, "2.0.0"));
            return new RunResult(0, "", "");
        };
    }

    public string Root { get; }

    public string Platform { get; }

    public Dictionary<string, string?> Env { get; }

    /// <summary>Replaces Env as the host sees it, for a test that must act on a variable read.</summary>
    public IReadOnlyDictionary<string, string?>? EnvView { get; set; }

    public DgPaths Paths { get; private set; }

    public DgPathSeams Seams => DgPathSeams.Current(Env) with { Cwd = Root };

    public void UseDgHome(string value)
    {
        Env["DG_HOME"] = value;
        Paths = DgPaths.Resolve(Seams).GetOrThrow();
    }

    public ManualTimeProvider Time { get; }

    public FakeControl Control { get; } = new();

    public FakeRunner Runner { get; } = new();

    public List<ProcessStart> Launched { get; } = [];

    public Func<ProcessStart, int> OnLaunch { get; set; } = _ => 31337;

    public Func<int, string, DaemonOwnership> Identify { get; set; } = (_, _) => DaemonOwnership.Unknown;

    public LifecycleTimeouts Timeouts { get; set; } = LifecycleTimeouts.Default;

    public string SelfPath => Path.Combine(Root, "install", "dg");

    public string HomeDir => Env["HOME"]!;

    public string Stdout => Encoding.UTF8.GetString(_out.ToArray());

    public string Stderr => Encoding.UTF8.GetString(_err.ToArray());

    public void ClearOutput()
    {
        _out.SetLength(0);
        _err.SetLength(0);
    }

    public LifecycleHost Host =>
        new()
        {
            Paths = Paths,
            Env = EnvView ?? Env,
            Output = new OutputWriter(_out),
            Error = new OutputWriter(_err),
            Platform = Platform,
            HomeDir = HomeDir,
            Uid = 1000,
            Control = Control,
            Runner = Runner,
            Identify = Identify,
            Time = Time,
            StartDetached = start =>
            {
                Launched.Add(start);
                return OnLaunch(start);
            },
            Timeouts = Timeouts,
            SelfPath = SelfPath,
        };

    public static DaemonHandle HandleOn(int port, int pid = 4242, string instanceId = Instance, string version = "1.2.3", double protocol = 1) =>
        new(pid, port, instanceId, new DaemonVersions(version, protocol));

    public void WritePidFile(DaemonHandle handle) => PidFile.Write(Paths.PidPath, handle);

    public void WriteProgram()
    {
        var program = Path.Combine(Paths.DataDir, "bin", "current", Platform == "win32" ? "dg.exe" : "dg");
        Directory.CreateDirectory(Path.GetDirectoryName(program)!);
        File.WriteAllText(program, "#!/bin/sh\n");
    }

    public string SystemdUnitPath => Path.Combine(Env["XDG_CONFIG_HOME"]!, "systemd", "user", "dg-daemon.service");

    public string WslTaskXmlPath => Path.Combine(Paths.DaemonDir, "dg-daemon-wsl.task.xml");

    public Task<int> RunAsync(params string[] argv) => RunWithAsync(null, argv);

    public Task<int> RunWithAsync(Action<Dictionary<string, IVerbHandler>>? register, params string[] argv)
    {
        TestStamp.WriteCurrent(Paths);
        TestStamp.WriteCurrent(DgPaths.Resolve(Seams).GetOrThrow());
        var host = Host;
        var handlers = new Dictionary<string, IVerbHandler>(LifecycleVerbs.Create(host), StringComparer.Ordinal);
        register?.Invoke(handlers);
        var program = new DaemonProgram(
            DaemonCommandTree.Load,
            handlers,
            Env,
            TerminalWidths.Default,
            host.Output,
            host.Error
        );
        return DriveAsync(program.RunAsync(argv, TestContext.Current.CancellationToken).AsTask());
    }

    public async Task<T> DriveAsync<T>(Task<T> task, TimeSpan? step = null, int maxSteps = 100_000)
    {
        var increment = step ?? TimeSpan.FromMilliseconds(100);
        for (var count = 0; !task.IsCompleted && count < maxSteps; count++)
        {
            await Task.Delay(1, TestContext.Current.CancellationToken);
            if (Time.HasArmedTimer)
                Time.Advance(increment);
        }
        return await task.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
    }

    public void Dispose() => Directory.Delete(Root, recursive: true);
}
