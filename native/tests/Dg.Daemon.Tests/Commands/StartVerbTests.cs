using Dg.Core.Daemon;
using Dg.Daemon.Autostart;
using Dg.Daemon.Commands;
using Dg.Daemon.Errors;
using Dg.Daemon.Serve;

namespace Dg.Daemon.Tests.Commands;

public sealed class StartVerbTests
{
    private const string Timeout = "dg daemon did not become healthy within the startup timeout";

    private static void SimulateDaemonOnLaunch(LifecycleRig rig, StubDaemon daemon, int pid = 5555, string instanceId = "fresh", string version = "2.0.0")
    {
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, pid, instanceId, version));
            return pid;
        };
    }

    private static void WriteSystemdUnit(LifecycleRig rig, string? dgHome = null)
    {
        var spec = new AutostartSpec
        {
            Name = "dg-daemon",
            Argv = [rig.SelfPath, "daemon", "serve"],
            DgHome = dgHome ?? rig.Env["DG_HOME"],
            LogPath = Path.Combine(rig.Paths.LogDir, "dg-daemon-autostart.log"),
        };
        var xdg = new Dictionary<string, string>(StringComparer.Ordinal);
        foreach (var key in new[] { "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME" })
            xdg[key] = rig.Env[key]!;
        Directory.CreateDirectory(Path.GetDirectoryName(rig.SystemdUnitPath)!);
        File.WriteAllText(rig.SystemdUnitPath, AutostartUnits.SystemdText(spec, xdg));
    }

    [Fact]
    public void Defaults_HoldTheBunStartupTimeout()
    {
        Assert.Equal(TimeSpan.FromMilliseconds(15_000), LifecycleTimeouts.Default.StartupTimeout);
        Assert.Equal(TimeSpan.FromMilliseconds(100), LifecycleTimeouts.Default.Poll);
    }

    [Fact]
    public async Task Start_LiveDaemon_PrintsTheAlreadyRunningLineAndStartsNothing()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 4242, version: "1.2.3"));

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Equal($"dg daemon already running on 127.0.0.1:{daemon.Port} (pid 4242, version 1.2.3)\n", rig.Stdout);
        Assert.Empty(rig.Launched);
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Start_LiveDaemonWithJson_PrintsOneLineWithStartedFalsePidPortAndVersion()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 4242, version: "1.2.3"));

        var exit = await rig.RunAsync("start", "--json");

        Assert.Equal(0, exit);
        Assert.Equal($"{{\"started\":false,\"pid\":4242,\"port\":{daemon.Port},\"version\":\"1.2.3\"}}\n", rig.Stdout);
    }

    [Fact]
    public async Task Start_LiveDaemonOfAnotherPackageVersionAndProtocol_PrintsItsVersionWithNoProtocolCheck()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 4242, version: "0.0.1-old", protocol: 99));

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Equal($"dg daemon already running on 127.0.0.1:{daemon.Port} (pid 4242, version 0.0.1-old)\n", rig.Stdout);
    }

    [Fact]
    public async Task Start_NoDaemon_StartsTheRunningDgWithDaemonServeDetachedAndPrintsTheStartedLine()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy("fresh");
        SimulateDaemonOnLaunch(rig, daemon);

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Equal($"dg daemon started on 127.0.0.1:{daemon.Port} (pid 5555, version 2.0.0)\n", rig.Stdout);
        var launched = Assert.Single(rig.Launched);
        Assert.Equal(rig.SelfPath, launched.Program);
        Assert.Equal(["daemon", "serve"], launched.Arguments);
        Assert.True(launched.Environment is null || launched.Environment["DG_HOME"] == rig.Env["DG_HOME"]);
    }

    [Fact]
    public async Task Start_NoDaemonWithJson_PrintsStartedTrue()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy("fresh");
        SimulateDaemonOnLaunch(rig, daemon);

        await rig.RunAsync("start", "--json");

        Assert.Equal($"{{\"started\":true,\"pid\":5555,\"port\":{daemon.Port},\"version\":\"2.0.0\"}}\n", rig.Stdout);
    }

    [Fact]
    public async Task Start_PidFileNamesADeadProcess_StartsANewDaemon()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), 4242, "stale"));
        using var daemon = StubDaemon.Healthy("fresh");
        SimulateDaemonOnLaunch(rig, daemon);

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Single(rig.Launched);
        Assert.StartsWith("dg daemon started on ", rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Start_DaemonWhoseFirstProbeFails_LaunchesOnceThenTimesOutBecauseNoNewInstanceAppears()
    {
        using var rig = new LifecycleRig();
        var probes = 0;
        using var daemon = new StubDaemon(request =>
            request.Path == "/healthz" && Interlocked.Increment(ref probes) > 1
                ? new StubReply(200, $$"""{"instanceId":"{{LifecycleRig.Instance}}"}""")
                : new StubReply(503, "{}"));
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 4242, version: "1.2.3"));

        var exit = await rig.RunAsync("start");

        Assert.Equal(1, exit);
        Assert.Single(rig.Launched);
        Assert.Equal($"dg daemon: {Timeout}\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
    }

    [Fact]
    public async Task Start_RecordedKeychainFailure_NamesItAndExitsSixtyNineWithoutWaitingOutTheTimeout()
    {
        using var rig = new LifecycleRig { Timeouts = LifecycleTimeouts.Default with { StartupTimeout = TimeSpan.FromSeconds(15) } };
        var begin = rig.Time.GetUtcNow();
        rig.OnLaunch = _ =>
        {
            DaemonStartFailure.Write(rig.Paths, DaemonExitCodes.KeychainUnreachable, "the keychain service is unreachable or locked");
            return 31337;
        };

        var exit = await rig.RunAsync("start");

        Assert.Equal(DaemonExitCodes.KeychainUnreachable, exit);
        Assert.Contains("the keychain service is unreachable or locked", rig.Stderr, StringComparison.Ordinal);
        Assert.Contains(Timeout, rig.Stderr, StringComparison.Ordinal);
        Assert.DoesNotContain("no resolvable candidate matches", rig.Stderr, StringComparison.Ordinal);
        Assert.Equal("", rig.Stdout);
        Assert.InRange((rig.Time.GetUtcNow() - begin).TotalMilliseconds, 0, 500);
    }

    [Fact]
    public async Task Start_ManagedUnitThatRecordsAKeychainFailure_NamesItOnTheTimeout()
    {
        using var rig = new LifecycleRig { Timeouts = LifecycleTimeouts.Default with { StartupTimeout = TimeSpan.FromSeconds(2) } };
        rig.WriteProgram();
        WriteSystemdUnit(rig);
        rig.Runner.Reply = argv =>
        {
            if (argv is [_, "--user", "restart", _])
                DaemonStartFailure.Write(rig.Paths, DaemonExitCodes.KeychainUnreachable, "the keychain service is unreachable or locked");
            return new RunResult(0, "", "");
        };

        var exit = await rig.RunAsync("start");

        Assert.Equal(DaemonExitCodes.KeychainUnreachable, exit);
        Assert.Contains($"{Timeout} (the keychain service is unreachable or locked)", rig.Stderr, StringComparison.Ordinal);
        Assert.Empty(rig.Launched);
    }

    [Fact]
    public async Task Start_NothingBecomesHealthy_FailsWithTheTimeoutTextAfterFifteenSecondsAndPrintsNoStdout()
    {
        using var rig = new LifecycleRig();
        var begin = rig.Time.GetUtcNow();

        var exit = await rig.RunAsync("start");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: {Timeout}\n", rig.Stderr);
        Assert.Equal("", rig.Stdout);
        Assert.InRange((rig.Time.GetUtcNow() - begin).TotalMilliseconds, 15_000, 15_300);
    }

    [Fact]
    public async Task Start_NativeWaitForStartIsBoundedByTheTimeoutsRecord()
    {
        using var rig = new LifecycleRig { Timeouts = LifecycleTimeouts.Default with { StartupTimeout = TimeSpan.FromSeconds(2) } };
        var begin = rig.Time.GetUtcNow();

        var exit = await rig.RunAsync("start");

        Assert.Equal(1, exit);
        Assert.InRange((rig.Time.GetUtcNow() - begin).TotalMilliseconds, 2_000, 2_300);
    }

    [Theory]
    [InlineData("start")]
    [InlineData("restart")]
    public async Task Start_WslNatNetworkingWithNoLiveDaemon_ExitsThreeWithTheBunTextAndStartsNothing(string verb)
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.Env["DG_WSL_NETWORKING_MODE"] = "nat";

        var exit = await rig.RunAsync(verb);

        Assert.Equal(3, exit);
        Assert.StartsWith("dg daemon: dg daemon refuses to start on WSL in NAT networking mode: loopback is only reachable", rig.Stderr, StringComparison.Ordinal);
        Assert.Empty(rig.Launched);
        Assert.Empty(rig.Runner.Ran);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Start_WslNatNetworkingWithALiveDaemon_StillPrintsTheAlreadyRunningLine()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.Env["DG_WSL_NETWORKING_MODE"] = "nat";
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.StartsWith("dg daemon already running on ", rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Start_WithALoginUnitOfThisHome_RunsTheManagerRestartOnceSpawnsNothingAndPrintsTheStartedLine()
    {
        using var rig = new LifecycleRig();
        WriteSystemdUnit(rig);
        using var daemon = StubDaemon.Healthy("fresh");
        rig.Runner.Reply = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 5555, "fresh", "2.0.0"));
            return new RunResult(0, "", "");
        };

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Equal([["systemctl", "--user", "restart", "dg-daemon.service"]], rig.Runner.Ran);
        Assert.Empty(rig.Launched);
        Assert.Equal($"dg daemon started on 127.0.0.1:{daemon.Port} (pid 5555, version 2.0.0)\n", rig.Stdout);
    }

    [Fact]
    public async Task Start_WithALoginUnitAndALiveDaemon_RunsNoManagerCommand()
    {
        using var rig = new LifecycleRig();
        WriteSystemdUnit(rig);
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

        await rig.RunAsync("start");

        Assert.Empty(rig.Runner.Ran);
        Assert.StartsWith("dg daemon already running on ", rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Start_ALoginUnitCommandThatFailsAndNothingBecomesHealthy_NamesTheCommandAndItsFirstStderrLine()
    {
        using var rig = new LifecycleRig { Timeouts = LifecycleTimeouts.Default with { StartupTimeout = TimeSpan.FromSeconds(1) } };
        WriteSystemdUnit(rig);
        rig.Runner.Reply = _ => new RunResult(1, "", "Unit not found\nsecond line");

        var exit = await rig.RunAsync("start");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: {Timeout} (systemctl --user restart dg-daemon.service failed: Unit not found)\n", rig.Stderr);
    }

    [Theory]
    [InlineData("win32", "End", "schtasks /End /TN dg-daemon failed: no task")]
    [InlineData("win32", "Run", "schtasks /Run /TN dg-daemon failed: cannot run")]
    [InlineData("win32", "Both", "schtasks /Run /TN dg-daemon failed: cannot run")]
    public async Task Start_TaskUnitWithFailingCommands_RunsEveryArgvAndNamesTheLastFailureInTheTimeoutText(string platform, string failing, string expected)
    {
        using var rig = new LifecycleRig(platform) { Timeouts = LifecycleTimeouts.Default with { StartupTimeout = TimeSpan.FromSeconds(1) } };
        rig.Env.Remove("DG_HOME");
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllBytes(Path.Combine(rig.Paths.DaemonDir, "dg-daemon.task.xml"), [0xFF, 0xFE]);
        rig.Runner.Reply = argv =>
            argv[1] == "/End" && failing is "End" or "Both" ? new RunResult(1, "", "no task\nmore")
            : argv[1] == "/Run" && failing is "Run" or "Both" ? new RunResult(1, "", "cannot run")
            : new RunResult(0, "", "");

        var exit = await rig.RunAsync("start");

        Assert.Equal(1, exit);
        Assert.Equal([["schtasks", "/End", "/TN", "dg-daemon"], ["schtasks", "/Run", "/TN", "dg-daemon"]], rig.Runner.Ran);
        Assert.Equal($"dg daemon: {Timeout} ({expected})\n", rig.Stderr);
    }

    [Fact]
    public async Task Start_LoginUnitRecordsAnotherDgHome_StartsDetachedAndRunsNoManagerCommand()
    {
        using var rig = new LifecycleRig();
        WriteSystemdUnit(rig, dgHome: "/elsewhere/dg");
        using var daemon = StubDaemon.Healthy("fresh");
        SimulateDaemonOnLaunch(rig, daemon);

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Empty(rig.Runner.Ran);
        Assert.Single(rig.Launched);
    }

    [Fact]
    public async Task Start_NoLoginUnit_StartsDetachedAndRunsNoManagerCommand()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy("fresh");
        SimulateDaemonOnLaunch(rig, daemon);

        await rig.RunAsync("start");

        Assert.Empty(rig.Runner.Ran);
        Assert.Single(rig.Launched);
    }

    [Fact]
    public async Task Start_LoginUnitRecordsAnotherXdgDataHomeThanTheCaller_StartsDetachedAndRunsNoManagerCommand()
    {
        using var rig = new LifecycleRig();
        var recorded = LoginUnit.Xdg(rig.Host);
        recorded["XDG_DATA_HOME"] = Path.Combine(rig.Root, "elsewhere");
        rig.WriteLoginUnit(AutostartKind.Systemd, recorded);
        using var daemon = StubDaemon.Healthy("fresh");
        SimulateDaemonOnLaunch(rig, daemon);

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Empty(rig.Runner.Ran);
        Assert.Single(rig.Launched);
    }

    [Fact]
    public async Task Start_LoginUnitRecordsTheXdgDataHomeOfTheCaller_RunsOneManagerRestartAndSpawnsNothing()
    {
        using var rig = new LifecycleRig();
        rig.Env["XDG_DATA_HOME"] = Path.Combine(rig.Root, "own-data");
        rig.WriteLoginUnit(AutostartKind.Systemd);
        using var daemon = StubDaemon.Healthy("fresh");
        rig.StartDaemonOnManagerStart(daemon);

        var exit = await rig.RunAsync("start");

        Assert.Equal(0, exit);
        Assert.Equal(["run systemctl --user restart dg-daemon.service"], rig.Events);
        Assert.Empty(rig.Launched);
    }

    [Theory]
    [InlineData(AutostartKind.Launchd)]
    [InlineData(AutostartKind.Task)]
    public async Task Start_LaunchdOrTaskLoginUnit_RunsEveryManagedRestartArgvInOrderAndSpawnsNothing(AutostartKind kind)
    {
        using var rig = new LifecycleRig(LifecycleRig.PlatformOf(kind));
        var unitPath = rig.WriteLoginUnit(kind);
        using var daemon = StubDaemon.Healthy("fresh");
        rig.StartDaemonOnManagerStart(daemon);

        var exit = await rig.RunAsync("start");

        string[] expected = kind == AutostartKind.Launchd
            ? [$"run launchctl bootstrap gui/1000 {unitPath}", "run launchctl kickstart -k gui/1000/com.detailedghost.dg-daemon"]
            : ["run schtasks /End /TN dg-daemon", "run schtasks /Run /TN dg-daemon"];
        Assert.Equal(0, exit);
        Assert.Equal(expected, rig.Events);
        Assert.Empty(rig.Launched);
        Assert.StartsWith("dg daemon started on ", rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task StartAsync_ResultIsAStartOutcomeRecordWithTheHandleAndTheStartedFlag()
    {
        using var rig = new LifecycleRig();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        var handle = LifecycleRig.HandleOn(daemon.Port);
        rig.WritePidFile(handle);

        var outcome = await StartVerb.StartAsync(rig.Host, TestContext.Current.CancellationToken);

        Assert.Equal(new StartOutcome(handle, false), outcome);
    }
}
