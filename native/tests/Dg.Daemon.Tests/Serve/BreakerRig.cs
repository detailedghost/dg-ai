using System.Text;
using System.Text.Json;
using Dg.Core.Abstractions;
using Dg.Core.Output;
using Dg.Core.Paths;
using Dg.Daemon.Gate;
using Dg.Daemon.Tests.Host;

namespace Dg.Daemon.Tests.Serve;

internal sealed class SteppedClock(DateTimeOffset start) : TimeProvider
{
    private readonly Lock _gate = new();
    private DateTimeOffset _now = start;

    public long NowMs
    {
        get
        {
            lock (_gate)
                return _now.ToUnixTimeMilliseconds();
        }
    }

    public override DateTimeOffset GetUtcNow()
    {
        lock (_gate)
            return _now;
    }

    public void Advance(TimeSpan by)
    {
        lock (_gate)
            _now += by;
    }
}

internal sealed record BreakerRun(int Exit, string Stderr);

internal sealed class BreakerRig : IDisposable
{
    public const string Line =
        "dg daemon: the native daemon failed to start 3 times in 10 minutes; running the Bun daemon. Set DG_DAEMON_NATIVE=1 to try again.";

    public BreakerRig()
    {
        Root = Directory.CreateTempSubdirectory("dg-breaker-serve-").FullName;
        Port = ServeHarness.FreePort();
        Env = ServeHarness.Env(Root, Port, null);
        foreach (var sub in new[] { "home", "dg", "run" })
            Directory.CreateDirectory(Path.Combine(Root, sub));
        Paths = DgPaths.Resolve(DgPathSeams.Current(Env)).GetOrThrow();
        Clock = new SteppedClock(DateTimeOffset.FromUnixTimeMilliseconds(1_800_000_000_000));
    }

    public string Root { get; }

    public int Port { get; }

    public Dictionary<string, string?> Env { get; }

    public DgPaths Paths { get; }

    public SteppedClock Clock { get; }

    public Dg.Daemon.Store.StoreSeams? Store { get; set; }

    public string BreakerPath => Path.Combine(Paths.DaemonDir, "native-starts.json");

    public void Seed(bool open, params long[] starts)
    {
        Directory.CreateDirectory(Paths.DaemonDir);
        File.WriteAllText(
            BreakerPath,
            $$"""{"version":"{{DaemonBuild.PackageVersion}}","starts":[{{string.Join(',', starts)}}],"open":{{(open ? "true" : "false")}}}"""
        );
    }

    public (long[] Starts, bool Open) Read()
    {
        if (!File.Exists(BreakerPath))
            return ([], false);
        using var document = JsonDocument.Parse(File.ReadAllText(BreakerPath));
        return (
            [.. document.RootElement.GetProperty("starts").EnumerateArray().Select(item => item.GetInt64())],
            document.RootElement.GetProperty("open").GetBoolean()
        );
    }

    public async Task<BreakerRun> BindFailureAsync(ICoreRunner? runner = null)
    {
        var host = new InMemoryHttpHost();
        host.Taking(Port);
        return await RunToExitAsync(host, runner);
    }

    public async Task<BreakerRun> RunToExitAsync(IHttpHost host, ICoreRunner? runner = null)
    {
        using var stderr = new MemoryStream();
        var options = Options(host, stderr, runner, new FakeShutdownSignals());
        var exit = await Dg.Daemon.Serve.DaemonServe.RunAsync(options, TestContext.Current.CancellationToken).AsTask().WaitAsync(TimeSpan.FromSeconds(30));
        return new BreakerRun(exit, Encoding.UTF8.GetString(stderr.ToArray()));
    }

    public async Task<BreakerRun> RunUntilReadyThenStopAsync(Action? afterReady = null)
    {
        using var stderr = new MemoryStream();
        var signals = new FakeShutdownSignals();
        var options = Options(new InMemoryHttpHost(), stderr, null, signals);
        var run = Dg.Daemon.Serve.DaemonServe.RunAsync(options, TestContext.Current.CancellationToken).AsTask();
        var limit = TimeSpan.FromSeconds(30);
        using var timeout = new CancellationTokenSource(limit);
        while (Dg.Core.Daemon.PidFile.Read(Paths.PidPath) is null)
        {
            if (run.IsCompleted)
                throw new InvalidOperationException($"serve exited {await run} before the pid write: {Encoding.UTF8.GetString(stderr.ToArray())}");
            await Task.Delay(25, timeout.Token);
        }
        afterReady?.Invoke();
        signals.Raise("SIGTERM");
        var exit = await run.WaitAsync(limit);
        return new BreakerRun(exit, Encoding.UTF8.GetString(stderr.ToArray()));
    }

    public void Dispose() => Directory.Delete(Root, recursive: true);

    private Dg.Daemon.Serve.ServeOptions Options(IHttpHost host, Stream stderr, ICoreRunner? runner, FakeShutdownSignals signals) =>
        new(Env, new OutputWriter(stderr))
        {
            Host = host,
            Signals = signals,
            CoreRunner = runner ?? FakeCoreRunner.Stamping(Env),
            ActiveDaemonPath = Path.Combine(Root, "active", "active-daemon.json"),
            Time = Clock,
            Store = Store,
            KeychainRetryDelays = Store is null ? null : [],
        };
}
