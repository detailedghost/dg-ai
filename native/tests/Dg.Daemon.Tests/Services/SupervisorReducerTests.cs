using Dg.Core.Json;
using Dg.Daemon.Serve;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Services;

public sealed class SupervisorReducerTests
{
    private const string Config = """{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv/app","enabled":true},"slow":{"continuous":true,"argv":["run"],"cwd":"/srv/app","enabled":true,"stopTimeoutMs":1500}}}""";

    private static MessageFacts FactsAt(DateTimeOffset now) =>
        new(now) { JobsConfig = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Config)) };

    private static ReducerHarness Rig(DateTimeOffset? start = null)
    {
        var at = start ?? TestStates.Epoch;
        return new ReducerHarness(TestStates.Start()) { Facts = FactsAt(at) };
    }

    private static void At(ReducerHarness rig, DateTimeOffset now) => rig.Facts = FactsAt(now);

    private static StartJobChild LastStart(ReducerHarness rig) => rig.Effects.OfType<StartJobChild>().Last();

    private static StartTimer LastTimer(ReducerHarness rig) => rig.Effects.OfType<StartTimer>().Last();

    private static IEnumerable<StartTimer> BackoffTimers(ReducerHarness rig) =>
        rig.Effects.OfType<StartTimer>().Where(timer => timer.Key.StartsWith(ServicesReducer.BackoffPrefix, StringComparison.Ordinal));

    private static void Fail(ReducerHarness rig, StartJobChild child, int code = 1) => rig.Send(new ChildExited(child.Key, code));

    [Fact]
    public void ServiceStartRequested_DeclaredService_StartsOneChildWithItsLabelAndARunId()
    {
        var rig = Rig();

        rig.Send(new ServiceStartRequested("svc"));

        var start = Assert.Single(rig.Effects.OfType<StartJobChild>());
        Assert.Equal("svc", start.Label);
        Assert.Equal(ServiceRunState.Running, rig.State.Services.Get("svc")!.State);
        Assert.Equal(start.RunId, rig.State.Services.Get("svc")!.RunId);
        Assert.Equal(1, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServiceStartRequested_UndeclaredLabel_StartsNothing()
    {
        var rig = Rig();

        rig.Send(new ServiceStartRequested("nope"));

        Assert.Empty(rig.Effects.OfType<StartJobChild>());
        Assert.Equal(0, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServiceStartRequested_AlreadyRunning_StartsNoSecondChild()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));

        rig.Send(new ServiceStartRequested("svc"));

        Assert.Single(rig.Effects.OfType<StartJobChild>());
    }

    [Fact]
    public void ChildExited_FailureCodes_WaitExponentialBackoffBeforeEachRestart()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));

        foreach (var failures in new[] { 1, 2, 3, 4 })
        {
            Fail(rig, LastStart(rig));

            Assert.Equal(ServiceRunState.Backoff, rig.State.Services.Get("svc")!.State);
            Assert.Equal(TimeSpan.FromMilliseconds(Supervisor.ExponentialBackoffMs(failures)), LastTimer(rig).Due);
            rig.Send(new TimerFired(LastTimer(rig).Key));
        }
        Assert.Equal(5, rig.Effects.OfType<StartJobChild>().Count());
        Assert.Equal(4, rig.State.Services.Get("svc")!.Restarts);
    }

    [Fact]
    public void ChildExited_ExitCodeZero_EndsTheServiceWithNoRestartTimer()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));

        Fail(rig, LastStart(rig), code: 0);

        Assert.Empty(BackoffTimers(rig));
        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("svc")!.State);
        Assert.Equal(0, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ChildExited_AfterAStableRun_ResetsTheBackoffToTheFirstStep()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));
        for (var i = 0; i < 2; i++)
        {
            Fail(rig, LastStart(rig));
            rig.Send(new TimerFired(LastTimer(rig).Key));
        }
        var stableFrom = TestStates.Epoch.AddMinutes(5);
        At(rig, stableFrom);
        Fail(rig, LastStart(rig));
        rig.Send(new TimerFired(LastTimer(rig).Key));
        At(rig, stableFrom.AddMilliseconds(Supervisor.StableRunMs));

        Fail(rig, LastStart(rig));

        Assert.Equal(TimeSpan.FromMilliseconds(Supervisor.ExponentialBackoffMs(1)), LastTimer(rig).Due);
    }

    [Fact]
    public void ServiceStopRequested_DuringBackoff_CancelsTheTimerAndALateTimerRestartsNothing()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));
        Fail(rig, LastStart(rig));
        var wait = LastTimer(rig);

        rig.Send(new ServiceStopRequested("svc"));
        rig.Send(new TimerFired(wait.Key));

        Assert.Contains(rig.Effects, effect => effect.Equals(new CancelTimer(wait.Key)));
        Assert.Single(rig.Effects.OfType<StartJobChild>());
        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("svc")!.State);
        Assert.Equal(0, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServiceStopRequested_WhileRunning_KillsTheChildWithItsStopGraceAndAnExitAfterItRestartsNothing()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("slow"));
        var child = LastStart(rig);

        rig.Send(new ServiceStopRequested("slow"));
        rig.Send(new ChildExited(child.Key, 143));
        rig.Send(new ChildExited(child.Key, 143));

        Assert.Equal(new KillChild(child.Key, 1500), Assert.Single(rig.Effects.OfType<KillChild>()));
        Assert.Empty(BackoffTimers(rig));
        Assert.Single(rig.Effects.OfType<StartJobChild>());
        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("slow")!.State);
    }

    [Fact]
    public void ServiceStartRequested_WhileTheStopIsInProgress_StartsNoSecondChild()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));
        var child = LastStart(rig);
        rig.Send(new ServiceStopRequested("svc"));

        rig.Send(new ServiceStartRequested("svc"));

        Assert.Single(rig.Effects.OfType<StartJobChild>());
        rig.Send(new ChildExited(child.Key, 143));
        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("svc")!.State);
    }

    [Fact]
    public void ChildExited_OfAnEarlierRun_ChangesNothing()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));
        var first = LastStart(rig);
        Fail(rig, first);
        rig.Send(new TimerFired(LastTimer(rig).Key));
        var before = rig.State.Services.Get("svc");
        var timers = rig.Effects.OfType<StartTimer>().Count();

        rig.Send(new ChildExited(first.Key, 1));

        Assert.Equal(before, rig.State.Services.Get("svc"));
        Assert.Equal(timers, rig.Effects.OfType<StartTimer>().Count());
    }

    [Fact]
    public void Shutdown_WithARunningService_KillsItInTheStopServicesStageAndExitsOnlyAfterTheLastStage()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));
        var child = LastStart(rig);

        rig.Send(new ShutdownRequested("SIGTERM"));

        Assert.Equal(ShutdownStage.StopServices, rig.State.Shutdown.Stage);
        Assert.Equal(child.Key, Assert.Single(rig.Effects.OfType<KillChild>()).Key);
        Assert.DoesNotContain(rig.Effects, effect => effect is ExitProcess);

        rig.Send(new ChildExited(child.Key, 143));

        Assert.NotEqual(ShutdownStage.StopServices, rig.State.Shutdown.Stage);
        for (var step = 0; step < 16 && rig.State.Shutdown.Stage is { } stage && stage != ShutdownStage.Exit; step++)
        {
            Assert.DoesNotContain(rig.Effects, effect => effect is ExitProcess);
            rig.Send(new ShutdownStageDone(stage));
        }
        Assert.Single(rig.Effects.OfType<ExitProcess>());
    }

    [Fact]
    public void Shutdown_ServiceInBackoff_CancelsItsTimerAndLeavesTheStageWithoutAKill()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc"));
        Fail(rig, LastStart(rig));
        var wait = LastTimer(rig);

        rig.Send(new ShutdownRequested("SIGTERM"));

        Assert.Contains(rig.Effects, effect => effect.Equals(new CancelTimer(wait.Key)));
        Assert.Empty(rig.Effects.OfType<KillChild>());
        Assert.NotEqual(ShutdownStage.StopServices, rig.State.Shutdown.Stage);
    }

    [Fact]
    public void EffectFailed_StartJobChildOfAService_BacksOffAndAnswersTheStartRequestWithTheStatus()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc") { RequestId = 41 });
        var start = LastStart(rig);

        rig.Send(new EffectFailed(start, "spawn threw"));

        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Backoff, entry.State);
        Assert.Null(entry.StartRequest);
        Assert.Equal("failed to start: spawn threw", entry.LastExit);
        var answer = Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == 41);
        Assert.Equal(200, answer.Response.Status);
        Assert.Contains(rig.Effects.OfType<WriteLog>(), log => log.Level == DaemonLogLevel.Warn && log.Text.StartsWith("service svc: failed to start: spawn threw; restarting in ", StringComparison.Ordinal));
        var wait = Assert.Single(BackoffTimers(rig));

        rig.Send(new TimerFired(wait.Key));

        Assert.Equal(2, rig.Effects.OfType<StartJobChild>().Count());
        Assert.Equal(ServiceRunState.Running, rig.State.Services.Get("svc")!.State);
    }

    [Fact]
    public void ServiceStartFailed_LaunchFailureAfterAGoodPreflight_BacksOffInsteadOfStopping()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc") { RequestId = 42 });
        var start = LastStart(rig);

        rig.Send(new ServiceStartFailed("svc", start.RunId, "pin changed") { AfterPreflight = true });

        Assert.Equal(ServiceRunState.Backoff, rig.State.Services.Get("svc")!.State);
        Assert.Equal(200, Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == 42).Response.Status);
        Assert.Single(BackoffTimers(rig));
    }

    [Fact]
    public void ServiceStartFailed_PreflightRefusal_StopsTheEntryAndAnswersTheRefusal()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc") { RequestId = 43 });
        var start = LastStart(rig);

        rig.Send(new ServiceStartFailed("svc", start.RunId, "cwd does not exist: /srv/app"));

        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Stopped, entry.State);
        Assert.Equal(0, rig.State.Services.RunningCount);
        Assert.Equal(400, Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == 43).Response.Status);
        Assert.Empty(BackoffTimers(rig));
    }
}
