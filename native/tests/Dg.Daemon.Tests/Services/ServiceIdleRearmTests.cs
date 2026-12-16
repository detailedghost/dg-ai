using Dg.Core.Json;
using Dg.Daemon.Serve;
using Dg.Daemon.Services;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Services;

public sealed class ServiceIdleRearmTests
{
    private const string Config = """{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv/app","enabled":false},"other":{"continuous":true,"argv":["run"],"cwd":"/srv/app","enabled":false}}}""";

    private static MessageFacts FactsAt(DateTimeOffset now) => new(now) { JobsConfig = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Config)) };

    private static ReducerHarness Rig() => new(TestStates.Start()) { Facts = FactsAt(TestStates.Epoch) };

    private static StartJobChild StartOf(ReducerHarness rig, string label) => rig.Effects.OfType<StartJobChild>().Last(start => start.Label == label);

    private static void FireIdleAfter(ReducerHarness rig, long dueMs)
    {
        rig.Facts = FactsAt(DateTimeOffset.FromUnixTimeMilliseconds(dueMs + 1));
        rig.Send(new TimerFired(SessionsReducer.IdleKey));
    }

    private static bool IdleExitRaised(ReducerHarness rig) => rig.Effects.OfType<Raise>().Any(raise => raise.Message is ShutdownRequested);

    [Fact]
    public void ChildExited_LastServiceAfterIdleFiredWhileItRan_RearmsTheIdleTimerThatLaterExitsTheDaemon()
    {
        var rig = Rig();
        rig.Send(new Started());
        rig.Send(new ServiceStartRequested("svc"));
        FireIdleAfter(rig, rig.State.Sessions.IdleDueAt!.Value);
        Assert.Null(rig.State.Sessions.IdleDueAt);
        Assert.False(IdleExitRaised(rig));
        var timersBefore = rig.Effects.OfType<StartTimer>().Count(timer => timer.Key == SessionsReducer.IdleKey);

        rig.Send(new ChildExited(StartOf(rig, "svc").Key, 0));

        Assert.Equal(timersBefore + 1, rig.Effects.OfType<StartTimer>().Count(timer => timer.Key == SessionsReducer.IdleKey));
        var due = Assert.NotNull(rig.State.Sessions.IdleDueAt);
        FireIdleAfter(rig, due);
        Assert.True(IdleExitRaised(rig));
    }

    [Fact]
    public void ChildExited_StopOfTheLastService_RearmsTheIdleTimer()
    {
        var rig = Rig();
        rig.Send(new Started());
        rig.Send(new ServiceStartRequested("svc"));
        FireIdleAfter(rig, rig.State.Sessions.IdleDueAt!.Value);
        rig.Send(new ServiceStopRequested("svc"));

        rig.Send(new ChildExited(StartOf(rig, "svc").Key, 143));

        Assert.Equal(ServiceRunState.Stopped, rig.State.Services.Get("svc")!.State);
        Assert.NotNull(rig.State.Sessions.IdleDueAt);
    }

    [Fact]
    public void ChildExited_SecondServiceStillRunning_KeepsTheIdleTimerOff()
    {
        var rig = Rig();
        rig.Send(new Started());
        rig.Send(new ServiceStartRequested("svc"));
        rig.Send(new ServiceStartRequested("other"));
        FireIdleAfter(rig, rig.State.Sessions.IdleDueAt!.Value);
        var timersBefore = rig.Effects.OfType<StartTimer>().Count(timer => timer.Key == SessionsReducer.IdleKey);

        rig.Send(new ChildExited(StartOf(rig, "svc").Key, 0));

        Assert.Equal(timersBefore, rig.Effects.OfType<StartTimer>().Count(timer => timer.Key == SessionsReducer.IdleKey));
        Assert.Null(rig.State.Sessions.IdleDueAt);
        Assert.Equal(1, rig.State.Services.RunningCount);
    }
}
