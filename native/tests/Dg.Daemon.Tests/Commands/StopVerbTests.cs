using Dg.Core.Daemon;
using Dg.Daemon.Autostart;
using Dg.Daemon.Commands;

namespace Dg.Daemon.Tests.Commands;

public sealed class StopVerbTests
{
    private const int DaemonPid = 4242;

    private sealed class Seeded : IDisposable
    {
        public Seeded(LifecycleRig rig, Func<StubRequest, StubReply?>? jobs = null, int pid = DaemonPid)
        {
            Rig = rig;
            Daemon = StubDaemon.Healthy(LifecycleRig.Instance, jobs);
            rig.WritePidFile(LifecycleRig.HandleOn(Daemon.Port, pid));
            rig.Control.Alive.Add(pid);
            rig.Control.OnSend = (target, signal) =>
            {
                if (target == pid && signal is ProcessSignal.Term or ProcessSignal.Kill)
                    rig.Control.Alive.Remove(pid);
                if (signal == ProcessSignal.Kill)
                    rig.Control.Alive.Remove(Math.Abs(target));
                return null;
            };
        }

        public LifecycleRig Rig { get; }

        public StubDaemon Daemon { get; }

        public void Dispose() => Daemon.Dispose();
    }

    private static StubReply JobsOf(string instanceId, string jobs) => new(200, $$"""{"instanceId":"{{instanceId}}","jobs":{{jobs}}}""");

    [Fact]
    public void Defaults_HoldTheBunWaitsAndPollInterval()
    {
        Assert.Equal(TimeSpan.FromMilliseconds(255_000), LifecycleTimeouts.Default.RegularStopWait);
        Assert.Equal(TimeSpan.FromMilliseconds(5_000), LifecycleTimeouts.Default.ForceStopWait);
        Assert.Equal(TimeSpan.FromMilliseconds(3_000), LifecycleTimeouts.Default.ListTimeout);
        Assert.Equal(TimeSpan.FromMilliseconds(100), LifecycleTimeouts.Default.Poll);
    }

    [Fact]
    public async Task Stop_LiveDaemon_SendsOneTermToTheDaemonAndNoSignalToAServiceThenRemovesThePidFile()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, """[{"pid":5001}]""") : null);

        var exit = await rig.RunAsync("stop");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon stopped (pid 4242)\n", rig.Stdout);
        Assert.Equal([(DaemonPid, ProcessSignal.Term)], rig.Control.Signals);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Stop_DaemonThatIgnoresTerm_FailsAfterTheRegularWaitOf255SecondsWithNoKillAndKeepsThePidFile()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        rig.Control.OnSend = (_, _) => null;
        var begin = rig.Time.GetUtcNow();

        var exit = await rig.RunAsync("stop");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg daemon (pid 4242) did not stop within 255 s — run dg daemon stop --force\n", rig.Stderr);
        Assert.Equal([(DaemonPid, ProcessSignal.Term)], rig.Control.Signals);
        Assert.True(File.Exists(rig.Paths.PidPath));
        Assert.InRange((rig.Time.GetUtcNow() - begin).TotalMilliseconds, 255_000, 255_300);
    }

    [Fact]
    public async Task Stop_NoPidFile_PrintsNoLiveDaemonAndSendsNoSignal()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("stop");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon: no live daemon\n", rig.Stdout);
        Assert.Empty(rig.Control.Signals);
    }

    [Fact]
    public async Task Stop_PidFileOfADeadProcess_RemovesItSaysSoAndSendsNoSignal()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort()));

        var exit = await rig.RunAsync("stop");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon: no live daemon (stale pid file removed)\n", rig.Stdout);
        Assert.Empty(rig.Control.Signals);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Stop_PidFileWithAPidThatCannotBeSignaled_ExitsOneNamesThePidFileAndSignalsNothing()
    {
        const int pid = 1;
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, pid: pid);

        var exit = await rig.RunAsync("stop");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: the pid file names pid {pid}, which is not a daemon pid; nothing was signaled — remove {rig.Paths.PidPath}\n", rig.Stderr);
        Assert.Empty(rig.Control.Signals);
    }

    [Fact]
    public async Task Stop_PidRunsButHealthzDoesNotAnswerAndNoForce_ExitsOneWithTheCannotAnswerTextAndSignalsNothing()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), DaemonPid));
        rig.Control.Alive.Add(DaemonPid);

        var exit = await rig.RunAsync("stop");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg daemon (pid 4242) does not answer — run dg daemon stop --force\n", rig.Stderr);
        Assert.Empty(rig.Control.Signals);
        Assert.True(File.Exists(rig.Paths.PidPath));
    }

    [Theory]
    [InlineData(DaemonOwnership.Unknown)]
    [InlineData(DaemonOwnership.Foreign)]
    public async Task Stop_SilentDaemonWithForceThatIsNotConfirmedAsOurs_KillsNothingAndSaysItCannotConfirm(DaemonOwnership identity)
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), DaemonPid));
        rig.Control.Alive.Add(DaemonPid);
        rig.Identify = (_, _) => identity;

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: pid 4242 does not answer and this CLI cannot confirm it is dg daemon; nothing was killed\n", rig.Stderr);
        Assert.Empty(rig.Control.Signals);
    }

    [Fact]
    public async Task Stop_SilentDaemonWithForceThatIsOurs_KillsItRemovesThePidFileAndWarnsThatAServiceCanRun()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), DaemonPid));
        rig.Control.Alive.Add(DaemonPid);
        rig.Control.OnSend = (pid, signal) =>
        {
            if (signal == ProcessSignal.Kill)
                rig.Control.Alive.Remove(pid);
            return null;
        };
        rig.Identify = (pid, pidFile) => pid == DaemonPid && pidFile == rig.Paths.PidPath ? DaemonOwnership.Ours : DaemonOwnership.Foreign;

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: could not list the jobs (the daemon does not answer); a job process can still run\n", rig.Stderr);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill)], rig.Control.Signals);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Stop_ForceOfAnAnsweringDaemon_KillsTheDaemonFirstThenEachServiceGroupAndAsksOnlyHealthzAndJobs()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(
            rig,
            request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, """[{"pid":5001},{"pid":1},{"pid":2.5},{"pid":"7"},{"name":"x"},{"pid":5002}]""") : null
        );
        rig.Control.Alive.Add(5001);
        rig.Control.Alive.Add(5002);
        var owner = Dg.Core.Daemon.OwnerToken.Ensure(rig.Paths);
        RunMark.Write(rig.Paths.DaemonDir, DaemonPid);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon stopped (pid 4242, forced)\n", rig.Stdout);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill), (-5001, ProcessSignal.Kill), (-5002, ProcessSignal.Kill)], rig.Control.Signals);
        Assert.Equal(["/healthz", "/jobs"], seeded.Daemon.Requests.Select(request => request.Path));
        var listing = seeded.Daemon.Requests[1];
        Assert.Equal(owner, listing.Headers["x-dg-owner-token"]);
        Assert.Equal($"127.0.0.1:{seeded.Daemon.Port}", listing.Headers["host"]);
        Assert.False(File.Exists(rig.Paths.PidPath));
        Assert.False(File.Exists(Path.Combine(rig.Paths.DaemonDir, RunMark.FileName)));
    }

    [Fact]
    public async Task Stop_ForceWhenAServiceGroupIsGone_FallsBackToSignalingTheServicePid()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, """[{"pid":5001}]""") : null);
        rig.Control.Alive.Add(5001);
        var inner = rig.Control.OnSend;
        rig.Control.OnSend = (pid, signal) => pid == -5001 ? SignalResult.NoSuchProcess : inner?.Invoke(pid, signal);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(0, exit);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill), (-5001, ProcessSignal.Kill), (5001, ProcessSignal.Kill)], rig.Control.Signals);
    }

    [Theory]
    [InlineData("""{"instanceId":"other","jobs":[{"pid":5001}]}""", "the answer is not from this daemon instance")]
    [InlineData("""{"instanceId":"instance-1"}""", "the answer is not from this daemon instance")]
    public async Task Stop_ForceWithAJobsAnswerOfAnotherInstanceOrNoJobs_KillsTheDaemonUsesNoServicePidAndExitsOneNamingTheFailure(string body, string cause)
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? new StubReply(200, body) : null);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: could not list the jobs ({cause}); a job process can still run\n", rig.Stderr);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill)], rig.Control.Signals);
    }

    [Fact]
    public async Task Stop_ForceWithJobsAnswerAboveOneMiB_KillsTheServicePidAtTheEnd()
    {
        const int filler = (1 << 20) + 4096;
        var jobs = $$"""[{"name":"{{new string('a', filler)}}"},{"pid":5001}]""";
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, jobs) : null);
        rig.Control.Alive.Add(5001);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.True(jobs.Length > 1 << 20);
        Assert.Equal(0, exit);
        Assert.Equal("dg daemon stopped (pid 4242, forced)\n", rig.Stdout);
        Assert.DoesNotContain("could not list the jobs", rig.Stderr, StringComparison.Ordinal);
        Assert.Equal(["kill 4242 Kill", "kill -5001 Kill"], rig.Events.Where(entry => entry.StartsWith("kill ", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task Stop_ForceWhenJobsAnswers500_KillsTheDaemonAndNamesTheStatusAndText()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? new StubReply(500, "boom\n") : null);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: could not list the jobs (500 boom); a job process can still run\n", rig.Stderr);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill)], rig.Control.Signals);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Stop_ForceWhenTheDaemonSurvivesTheKill_FailsAfterFiveSecondsAndKeepsThePidFile()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);
        rig.Control.OnSend = (_, _) => null;
        var begin = rig.Time.GetUtcNow();

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: dg daemon (pid 4242) or a job did not exit after the kill\n", rig.Stderr);
        Assert.InRange((rig.Time.GetUtcNow() - begin).TotalMilliseconds, 5_000, 5_300);
        Assert.True(File.Exists(rig.Paths.PidPath));
    }

    [Theory]
    [InlineData("stop")]
    [InlineData("stop --force")]
    public async Task Stop_OnWindows_EndsTheDaemonWithOneTaskkillAndEachServiceTreeAndSendsNoSignal(string line)
    {
        using var rig = new LifecycleRig("win32");
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, """[{"pid":5001}]""") : null);
        rig.Control.Alive.Add(5001);
        RunMark.Write(rig.Paths.DaemonDir, DaemonPid);

        var exit = await rig.RunAsync(line.Split(' '));

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon stopped (pid 4242, forced)\n", rig.Stdout);
        Assert.Equal([(DaemonPid, false), (5001, true)], rig.Control.Taskkills);
        Assert.Empty(rig.Control.Signals);
        Assert.False(File.Exists(Path.Combine(rig.Paths.DaemonDir, RunMark.FileName)));
    }

    [Fact]
    public async Task Stop_ForceWithASystemdLoginUnit_KillsTheDaemonThenStopsTheUnitAndKeepsTheUnitFile()
    {
        using var rig = new LifecycleRig();
        var spec = new AutostartSpec { Name = "dg-daemon", Argv = [rig.SelfPath, "daemon", "serve"], DgHome = rig.Env["DG_HOME"], LogPath = "/log" };
        var xdg = new[] { "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME" }.ToDictionary(key => key, key => rig.Env[key]!, StringComparer.Ordinal);
        Directory.CreateDirectory(Path.GetDirectoryName(rig.SystemdUnitPath)!);
        File.WriteAllText(rig.SystemdUnitPath, AutostartUnits.SystemdText(spec, xdg));
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);
        var killedBeforeStop = false;
        rig.Runner.Reply = _ =>
        {
            killedBeforeStop = rig.Control.Signals.Count == 1;
            return new RunResult(0, "", "");
        };

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(0, exit);
        Assert.Equal([["systemctl", "--user", "stop", "dg-daemon.service"]], rig.Runner.Ran);
        Assert.True(killedBeforeStop);
        Assert.True(File.Exists(rig.SystemdUnitPath));
    }

    [Fact]
    public async Task Stop_RegularStopWithASystemdLoginUnitOnPosix_RunsNoManagerCommand()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        Directory.CreateDirectory(Path.GetDirectoryName(rig.SystemdUnitPath)!);
        File.WriteAllText(rig.SystemdUnitPath, "[Service]\n");

        await rig.RunAsync("stop");

        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Stop_ADaemonThatStartedInTheMeanwhile_KeepsTheNewPidFile()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        var inner = rig.Control.OnSend;
        rig.Control.OnSend = (pid, signal) =>
        {
            var result = inner?.Invoke(pid, signal);
            if (signal == ProcessSignal.Term)
                rig.WritePidFile(LifecycleRig.HandleOn(seeded.Daemon.Port, 9999, "newer"));
            return result;
        };

        var exit = await rig.RunAsync("stop");

        Assert.Equal(0, exit);
        Assert.Equal("newer", PidFile.Read(rig.Paths.PidPath)?.InstanceId);
    }

    [Fact]
    public async Task Stop_TermAnswerOfNoSuchProcess_IsTreatedAsAnAlreadyEndedDaemon()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        rig.Control.OnSend = (_, signal) => signal == ProcessSignal.Term ? SignalResult.NoSuchProcess : null;
        rig.Control.Alive.Clear();

        var exit = await rig.RunAsync("stop");

        Assert.Equal(0, exit);
        Assert.Equal("dg daemon stopped (pid 4242)\n", rig.Stdout);
    }

    [Fact]
    public async Task Stop_TermRefusedForAnotherReason_ExitsOneNamingTheSignalAndPid()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        rig.Control.OnSend = (_, signal) => signal == ProcessSignal.Term ? SignalResult.NotPermitted : null;

        var exit = await rig.RunAsync("stop");

        Assert.Equal(1, exit);
        Assert.StartsWith("dg daemon: could not send SIGTERM to dg daemon (pid 4242): ", rig.Stderr, StringComparison.Ordinal);
    }

    [Fact]
    public async Task StopAsync_ResultIsAStopOutcomeRecord()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        var task = StopVerb.StopAsync(rig.Host, false, TestContext.Current.CancellationToken);

        var outcome = await rig.DriveAsync(task);

        Assert.Equal(new StopOutcome.Stopped(DaemonPid, false), outcome);
    }

    [Fact]
    public async Task StopAsync_NoDaemon_ResultIsNoDaemon()
    {
        using var rig = new LifecycleRig();

        var outcome = await StopVerb.StopAsync(rig.Host, false, TestContext.Current.CancellationToken);

        Assert.IsType<StopOutcome.NoDaemon>(outcome);
    }

    [Fact]
    public async Task Restart_LiveDaemon_PrintsTheStoppedLineThenTheStartedLineOfANewDaemon()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig);
        using var replacement = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(replacement.Port, 5555, "fresh", "2.0.0"));
            return 5555;
        };

        var exit = await rig.RunAsync("restart");

        Assert.Equal(0, exit);
        Assert.Equal($"dg daemon stopped (pid 4242)\ndg daemon started on 127.0.0.1:{replacement.Port} (pid 5555, version 2.0.0)\n", rig.Stdout);
    }

    [Fact]
    public async Task Restart_NoDaemon_PrintsNoLiveDaemonThenTheStartedLine()
    {
        using var rig = new LifecycleRig();
        using var replacement = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(replacement.Port, 5555, "fresh", "2.0.0"));
            return 5555;
        };

        var exit = await rig.RunAsync("restart");

        Assert.Equal(0, exit);
        Assert.Equal($"dg daemon: no live daemon\ndg daemon started on 127.0.0.1:{replacement.Port} (pid 5555, version 2.0.0)\n", rig.Stdout);
    }

    [Fact]
    public async Task Restart_WhenTheStopFails_StartsNothingAndExitsOne()
    {
        using var rig = new LifecycleRig();
        rig.WritePidFile(LifecycleRig.HandleOn(StubDaemon.ClosedPort(), DaemonPid));
        rig.Control.Alive.Add(DaemonPid);

        var exit = await rig.RunAsync("restart");

        Assert.Equal(1, exit);
        Assert.Empty(rig.Launched);
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Restart_ForceOfAnAnsweringDaemon_KillsThenStartsAndPrintsTheForcedAndStartedLines()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);
        using var replacement = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(replacement.Port, 5555, "fresh", "2.0.0"));
            return 5555;
        };

        var exit = await rig.RunAsync("restart", "--force");

        Assert.Equal(0, exit);
        Assert.StartsWith("dg daemon stopped (pid 4242, forced)\ndg daemon started on ", rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Restart_WithALoginUnit_TermsTheDaemonThenRunsTheManagerRestartAndPrintsTheStoppedAndStartedLines()
    {
        using var rig = new LifecycleRig();
        rig.WriteLoginUnit(AutostartKind.Systemd);
        using var seeded = new Seeded(rig);
        using var replacement = StubDaemon.Healthy("fresh");
        rig.StartDaemonOnManagerStart(replacement);

        var exit = await rig.RunAsync("restart");

        Assert.Equal(0, exit);
        Assert.Equal([$"kill {DaemonPid} Term", "run systemctl --user restart dg-daemon.service"], rig.Events);
        Assert.Equal($"dg daemon stopped (pid 4242)\ndg daemon started on 127.0.0.1:{replacement.Port} (pid 5555, version 2.0.0)\n", rig.Stdout);
        Assert.Empty(rig.Launched);
    }

    [Fact]
    public async Task Restart_ForceWithALoginUnit_KillsThenStopsTheUnitThenRunsTheManagerRestart()
    {
        using var rig = new LifecycleRig();
        rig.WriteLoginUnit(AutostartKind.Systemd);
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);
        using var replacement = StubDaemon.Healthy("fresh");
        rig.StartDaemonOnManagerStart(replacement);

        var exit = await rig.RunAsync("restart", "--force");

        Assert.Equal(0, exit);
        Assert.Equal(
            [$"kill {DaemonPid} Kill", "run systemctl --user stop dg-daemon.service", "run systemctl --user restart dg-daemon.service"],
            rig.Events
        );
        Assert.Empty(rig.Launched);
    }

    [Theory]
    [InlineData("stop")]
    [InlineData("stop --force")]
    public async Task Stop_OnWindowsWithATaskUnit_EndsTheTaskOnceBeforeTheTaskkillAndKeepsTheTaskXml(string line)
    {
        using var rig = new LifecycleRig("win32");
        var unitPath = rig.WriteLoginUnit(AutostartKind.Task);
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);

        var exit = await rig.RunAsync(line.Split(' '));

        Assert.Equal(0, exit);
        Assert.Equal(["run schtasks /End /TN dg-daemon", $"taskkill {DaemonPid} False"], rig.Events);
        Assert.True(File.Exists(unitPath));
    }

    [Fact]
    public async Task Stop_ForceWithALaunchdUnit_KillsThenBootsTheLabelOutAndKeepsThePlist()
    {
        using var rig = new LifecycleRig("darwin");
        var unitPath = rig.WriteLoginUnit(AutostartKind.Launchd);
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(0, exit);
        Assert.Equal([$"kill {DaemonPid} Kill", "run launchctl bootout gui/1000/com.detailedghost.dg-daemon"], rig.Events);
        Assert.True(File.Exists(unitPath));
    }

    [Theory]
    [InlineData(AutostartKind.Systemd)]
    [InlineData(AutostartKind.Launchd)]
    [InlineData(AutostartKind.Task)]
    public async Task Start_AfterAForceStopWithALoginUnit_GoesThroughTheManagerAndSpawnsNothing(AutostartKind kind)
    {
        using var rig = new LifecycleRig(LifecycleRig.PlatformOf(kind));
        var unitPath = rig.WriteLoginUnit(kind);
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? JobsOf(LifecycleRig.Instance, "[]") : null);
        using var replacement = StubDaemon.Healthy("fresh");
        rig.StartDaemonOnManagerStart(replacement);
        await rig.RunAsync("stop", "--force");
        rig.Events.Clear();

        var exit = await rig.RunAsync("start");

        string[] expected = kind switch
        {
            AutostartKind.Systemd => ["run systemctl --user restart dg-daemon.service"],
            AutostartKind.Launchd => [$"run launchctl bootstrap gui/1000 {unitPath}", "run launchctl kickstart -k gui/1000/com.detailedghost.dg-daemon"],
            _ => ["run schtasks /End /TN dg-daemon", "run schtasks /Run /TN dg-daemon"],
        };
        Assert.Equal(0, exit);
        Assert.Equal(expected, rig.Events);
        Assert.Empty(rig.Launched);
    }

    [Theory]
    [InlineData(404, "none")]
    [InlineData(403, "forbidden")]
    public async Task Stop_ForceWhenJobsAnswersAClientError_KillsTheDaemonNamesTheStatusAndNeverAsksServices(int status, string body)
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? new StubReply(status, body) : null);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: could not list the jobs ({status} {body}); a job process can still run\n", rig.Stderr);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill)], rig.Control.Signals);
        Assert.Equal(["/healthz", "/jobs"], seeded.Daemon.Requests.Select(request => request.Path));
    }

    [Fact]
    public async Task Stop_ForceWhenTheJobsConnectionClosesWithNoAnswer_KillsTheDaemonAndNamesTheNetworkFailure()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(rig, request => request.Path == "/jobs" ? new StubReply(0, "") : null);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.StartsWith("dg daemon: could not list the jobs (", rig.Stderr, StringComparison.Ordinal);
        Assert.EndsWith("); a job process can still run\n", rig.Stderr, StringComparison.Ordinal);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill)], rig.Control.Signals);
        Assert.False(File.Exists(rig.Paths.PidPath));
    }

    [Fact]
    public async Task Stop_ForceWhenJobsAnswersOnlyAServicesKey_IgnoresItSignalsNoServiceAndNeverAsksServices()
    {
        using var rig = new LifecycleRig();
        using var seeded = new Seeded(
            rig,
            request => request.Path == "/jobs" ? new StubReply(200, $$"""{"instanceId":"{{LifecycleRig.Instance}}","services":[{"pid":5001}]}""") : null
        );
        rig.Control.Alive.Add(5001);

        var exit = await rig.RunAsync("stop", "--force");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: could not list the jobs (the answer is not from this daemon instance); a job process can still run\n", rig.Stderr);
        Assert.Equal([(DaemonPid, ProcessSignal.Kill)], rig.Control.Signals);
        Assert.Equal(["/healthz", "/jobs"], seeded.Daemon.Requests.Select(request => request.Path));
    }
}
