using Dg.Cli;
using Dg.Core.Paths;
using Dg.Parity.Tests.Harness;
using Dg.Routing;

namespace Dg.Parity.Tests.Daemon;

public sealed class DaemonServeFrontDoorTests
{
    private static readonly string[] Serve = ["daemon", "serve"];

    private static string Expected(string[] argv) =>
        $"core argv:{string.Concat(argv.Select(a => $" [{a}]"))}\ncore stdin:\n";

    [Fact]
    public void Resolve_DaemonServe_IsTheNativeDaemonCommand()
    {
        var target = CompositionRoot.BuildRoute(ProcessEnvironment.Capture()).Resolve(Serve);

        Assert.Equal("daemon", Assert.IsType<Route.Native>(target).Command.Name);
    }

    [Fact]
    public async Task Run_NativeFlagZero_ExecsCoreWithOriginalArgv()
    {
        var run = await Front(Serve, [("DG_DAEMON_NATIVE", "0")]);

        Assert.Equal(Expected(Serve), run.Stdout);
        Assert.Equal(0, run.Exit);
    }

    [Fact]
    public async Task Run_ConfigDaemonNativeFalse_ExecsCoreWithOriginalArgv()
    {
        var run = await Front(Serve, [], config: "[daemon]\nnative = false\n");

        Assert.Equal(Expected(Serve), run.Stdout);
    }

    [Fact]
    public async Task Run_DgFrontZero_ExecsCoreEvenWithTheNativeFlagOne()
    {
        var run = await Front(Serve, [("DG_FRONT", "0"), ("DG_DAEMON_NATIVE", "1")]);

        Assert.Equal(Expected(Serve), run.Stdout);
    }

    [Fact]
    public async Task Run_ConfigThatDoesNotParse_ExecsCoreSoTheBunDaemonReportsTheConfigError()
    {
        var run = await Front(Serve, [], config: "[daemon\nnative = false\n");

        Assert.Equal(Expected(Serve), run.Stdout);
    }

    [Theory]
    [InlineData("daemon", "__complete", "x")]
    [InlineData("daemon", "__prestart")]
    [InlineData("daemon", "__crash-notice", "gave-up")]
    public async Task Run_HiddenWordsOnTheDefaultGate_ExecCoreWithOriginalArgv(params string[] argv)
    {
        var run = await Front(argv, []);

        Assert.Equal(Expected(argv), run.Stdout);
    }

    [Theory]
    [InlineData("2")]
    [InlineData("")]
    public async Task Run_NativeFlagOtherThanZeroOrOne_UsesTheConfigKey(string flag)
    {
        var off = await Front(Serve, [("DG_DAEMON_NATIVE", flag)], config: "[daemon]\nnative = false\n");

        Assert.Equal(Expected(Serve), off.Stdout);
    }

    [Fact]
    public async Task Run_AutostartStatusOnTheDefaultGate_RunsNativelyAndWithTheFlagZeroRunsInCore()
    {
        string[] argv = ["autostart", "status"];

        var native = await Front(argv, []);
        var core = await Front(argv, [("DG_DAEMON_NATIVE", "0")]);

        Assert.DoesNotContain("core argv:", native.Stdout, StringComparison.Ordinal);
        Assert.Equal(Expected(argv), core.Stdout);
    }

    [Fact]
    public async Task Run_JobListWithTheFlagZeroOrAConfigFalse_RunsInCore()
    {
        string[] argv = ["job", "list"];

        var flag = await Front(argv, [("DG_DAEMON_NATIVE", "0")]);
        var config = await Front(argv, [], config: "[daemon]\nnative = false\n");

        Assert.Equal(Expected(argv), flag.Stdout);
        Assert.Equal(Expected(argv), config.Stdout);
    }

    [Fact]
    public async Task Serve_DefaultGateWithNoVariable_StartsTheNativeDaemonProcess()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell shim");
        using var home = new NativeHome();
        var port = NativeHome.FreePort();
        var env = home.Env(port);
        env.Remove("DG_DAEMON_NATIVE");
        using var daemon = RunningDaemon.Spawn(home.Install, env, port);

        var handle = await daemon.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(handle.GetProperty("pid").GetInt32(), daemon.ProcessId);
        Assert.Equal(Path.GetFullPath(daemon.Install), daemon.ExePath());
        Assert.DoesNotContain("daemon serve", home.ShimCalls);
    }

    [Fact]
    public async Task Serve_ThreeNativeStartsThatFailAtTheBind_SendTheFourthToDgCoreWithTheBreakerLine()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell shim");
        using var home = new NativeHome();
        using var occupant = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
        occupant.Start();
        var port = ((System.Net.IPEndPoint)occupant.LocalEndpoint).Port;
        var env = home.Env(port).Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value!, StringComparer.Ordinal);
        env.Remove("DG_DAEMON_NATIVE");
        var limit = TimeSpan.FromSeconds(60);

        for (var attempt = 0; attempt < 3; attempt++)
        {
            var failed = await Proc.RunAsync(home.Install, ["daemon", "serve"], env, Path.GetDirectoryName(home.Install)!, "", true, limit);
            Assert.Equal(2, failed.Exit);
            Assert.DoesNotContain("failed to start 3 times", failed.Stderr, StringComparison.Ordinal);
        }
        var fourth = await Proc.RunAsync(home.Install, ["daemon", "serve"], env, Path.GetDirectoryName(home.Install)!, "", true, limit);

        Assert.Contains(
            "dg daemon: the native daemon failed to start 3 times in 10 minutes; running the Bun daemon. Set DG_DAEMON_NATIVE=1 to try again.",
            fourth.Stderr,
            StringComparison.Ordinal
        );
        Assert.Contains("daemon serve", home.ShimCalls);
    }

    private static async Task<RunResult> Front(string[] argv, (string, string)[] env, string? config = null)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake dg-core is a POSIX script");
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        var entry = new ParityCase(
            "daemon-serve-front",
            argv,
            Config: config,
            Env: new[] { ("DG_BUILD_VERSION", "9.9.9-front") }.Concat(env).ToDictionary(static e => e.Item1, static e => e.Item2)
        );
        sandbox.Materialize(entry);
        return await Proc.RunAsync(
            host.WithCore,
            argv,
            sandbox.Env(entry, host, "echo"),
            sandbox.WorkingDirectory(entry),
            "",
            true,
            TimeSpan.FromSeconds(30)
        );
    }
}
