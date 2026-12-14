using Dg.Core.Json;
using Dg.Daemon.Serve;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Services;

public sealed class ServiceLaunchFailureTests
{
    private const string Config = """{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv/app","enabled":false}}}""";
    private const long RequestId = 77;

    private static ReducerHarness Rig() =>
        new(TestStates.Start()) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Config)) } };

    private static (ReducerHarness Rig, StartJobChild Start) Requested(long? requestId = RequestId)
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc") { RequestId = requestId });
        return (rig, rig.Effects.OfType<StartJobChild>().Single());
    }

    private static ServiceStartFailed LaunchFailure(StartJobChild start, string reason = "pin changed") =>
        new("svc", start.RunId, reason) { AfterPreflight = true };

    private static IEnumerable<StartTimer> BackoffTimers(ReducerHarness rig) =>
        rig.Effects.OfType<StartTimer>().Where(timer => timer.Key.StartsWith(ServicesReducer.BackoffPrefix, StringComparison.Ordinal));

    [Fact]
    public void ServiceStartFailed_AfterPreflightBeforeLaunch_BacksOffWithTheFirstDelayTheWarnLogAndTheFailedLastExit()
    {
        var (rig, start) = Requested();

        rig.Send(LaunchFailure(start));

        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Backoff, entry.State);
        Assert.Equal("failed to start: pin changed", entry.LastExit);
        var timer = Assert.Single(BackoffTimers(rig));
        Assert.Equal(entry.BackoffKey, timer.Key);
        Assert.Equal(TimeSpan.FromMilliseconds(Supervisor.ExponentialBackoffMs(entry.Failures)), timer.Due);
        Assert.Contains(
            rig.Effects.OfType<WriteLog>(),
            log => log.Level == DaemonLogLevel.Warn && log.Text == $"service svc: failed to start: pin changed; restarting in {Supervisor.ExponentialBackoffMs(1)}ms"
        );
        Assert.DoesNotContain(rig.Effects.OfType<WriteLog>(), log => log.Text.StartsWith("service svc stopped", StringComparison.Ordinal));
        Assert.Equal(1, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServiceStartFailed_AfterPreflight_AnswersThePendingStartRequestExactlyOnceWithTheServiceStatus()
    {
        var (rig, start) = Requested();

        rig.Send(LaunchFailure(start));

        var answer = Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == RequestId);
        Assert.Equal(200, answer.Response.Status);
        Assert.Null(rig.State.Services.Get("svc")!.StartRequest);
        Assert.Single(rig.Effects.OfType<Respond>());
    }

    [Theory]
    [InlineData(ServiceFailKind.Invalid, 400)]
    [InlineData(ServiceFailKind.Conflict, 409)]
    public void ServiceStartFailed_PreflightRefusal_StopsAnswersTheRefusalAndArmsNoTimer(ServiceFailKind kind, int status)
    {
        var (rig, start) = Requested();

        rig.Send(new ServiceStartFailed("svc", start.RunId, "refused") { Kind = kind });

        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Stopped, entry.State);
        Assert.Equal("failed to start: refused", entry.LastExit);
        Assert.Equal(status, Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == RequestId).Response.Status);
        Assert.Empty(BackoffTimers(rig));
        Assert.Equal(0, rig.State.Services.RunningCount);
    }

    [Fact]
    public void TimerFired_BackoffKeyAfterALaunchFailure_StartsANewChildWithoutPreflight()
    {
        var (rig, start) = Requested();
        rig.Send(LaunchFailure(start));
        var timer = Assert.Single(BackoffTimers(rig));

        rig.Send(new TimerFired(timer.Key));

        var restart = rig.Effects.OfType<StartJobChild>().Last();
        Assert.NotEqual(start.Key, restart.Key);
        Assert.True(restart.Service);
        Assert.False(restart.Preflight);
        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Running, entry.State);
        Assert.Equal(1, entry.Restarts);
    }

    [Fact]
    public void ServiceStartFailed_AfterPreflightWhileStopping_GoesToStoppedWithNoTimer()
    {
        var (rig, start) = Requested();
        rig.Send(new ServiceStopRequested("svc"));

        rig.Send(LaunchFailure(start));

        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("svc")!.State);
        Assert.Empty(BackoffTimers(rig));
        Assert.Equal(0, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServiceStartFailed_AfterPreflightDuringShutdown_GoesToStoppedWithNoTimer()
    {
        var rig = Rig();
        rig.Send(new ShutdownRequested("SIGTERM"));
        rig.Send(new ServiceStartRequested("svc"));
        var start = rig.Effects.OfType<StartJobChild>().Single();
        Assert.NotNull(rig.State.Shutdown.Stage);
        Assert.False(rig.State.Services.Get("svc")!.Stopping);

        rig.Send(LaunchFailure(start));

        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("svc")!.State);
        Assert.Empty(BackoffTimers(rig));
    }

    [Fact]
    public void EffectFailed_StartJobChildOfAService_TakesTheBackoffPathNotTheStoppedPath()
    {
        var (rig, start) = Requested();

        rig.Send(new EffectFailed(start, "spawn threw"));

        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Backoff, entry.State);
        Assert.Equal("failed to start: spawn threw", entry.LastExit);
        Assert.Single(BackoffTimers(rig));
        Assert.Equal(200, Assert.Single(rig.Effects.OfType<Respond>()).Response.Status);
    }

    [Fact]
    public void ServiceStartFailed_ForAnEarlierRunId_ChangesNothing()
    {
        var (rig, start) = Requested();
        var before = rig.State.Services.Get("svc");

        rig.Send(new ServiceStartFailed("svc", start.RunId - 1, "late") { AfterPreflight = true });

        Assert.Equal(before, rig.State.Services.Get("svc"));
        Assert.Empty(BackoffTimers(rig));
    }
}
