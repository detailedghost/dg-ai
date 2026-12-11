using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Sessions;

public sealed class IdleTtlTests
{
    private const int IdleMs = 200;

    private static SessionRig Rig() =>
        new(state => state with { Sessions = SessionsState.Empty with { Config = new SessionConfig { IdleTtlMs = IdleMs, SessionTtlMs = 60_000 } } });

    private static DateTimeOffset At(long ms) => TestStates.Epoch.AddMilliseconds(ms);

    private static string IdleKeyOf(SessionRig rig) =>
        rig.EffectsOf<StartTimer>().Last(timer => timer.Due == TimeSpan.FromMilliseconds(IdleMs)).Key;

    private static bool ShutdownRaised(SessionRig rig) =>
        rig.EffectsOf<Raise>().Any(raise => raise.Message is ShutdownRequested);

    [Fact]
    public void Started_NoSessions_ArmsTheIdleTimerForTheConfiguredWindow()
    {
        var rig = Rig();

        rig.Send(new Started());

        Assert.Single(rig.EffectsOf<StartTimer>(), timer => timer.Due == TimeSpan.FromMilliseconds(IdleMs));
    }

    [Fact]
    public void Started_WithARestoredSession_ArmsNoIdleTimer()
    {
        var rig = Rig();
        rig.StartSession();
        rig.Clear();

        rig.Send(new Started());

        Assert.DoesNotContain(rig.EffectsOf<StartTimer>(), timer => timer.Due == TimeSpan.FromMilliseconds(IdleMs));
    }

    [Fact]
    public void TimerFired_IdleKeyAtTheDueTimeWithNothingPinning_LogsAndRaisesAShutdown()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.Now = At(IdleMs);

        rig.Send(new TimerFired(key));

        Assert.True(ShutdownRaised(rig));
        Assert.Contains(
            "idle TTL expired with no sessions, connections, enabled jobs or running services — exiting",
            rig.LogLines
        );
    }

    [Fact]
    public void TimerFired_IdleKeyWhileASessionExists_ExitsNothing()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.StartSession();
        rig.Now = At(IdleMs * 3);

        rig.Send(new TimerFired(key));

        Assert.False(ShutdownRaised(rig));
    }

    [Fact]
    public void Start_InsideTheWindow_CancelsTheIdleTimerAndArmsNoneWhileTheSessionLives()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.Clear();
        rig.Now = At(IdleMs / 2);

        var record = rig.StartSession();

        Assert.Contains(rig.EffectsOf<CancelTimer>(), cancel => cancel.Key == key);
        Assert.DoesNotContain(rig.EffectsOf<StartTimer>(), timer => timer.Key == key);
        rig.Send(new TimerFired(key));
        Assert.False(ShutdownRaised(rig));
        Assert.NotNull(record);
    }

    [Fact]
    public void SessionClose_LeavingNothing_ArmsTheIdleTimerAgainFromNow()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        var record = rig.StartSession();
        rig.Clear();
        rig.Now = At(5_000);

        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));

        Assert.Contains(rig.EffectsOf<CancelTimer>(), cancel => cancel.Key == key);
        Assert.Contains(rig.EffectsOf<StartTimer>(), timer => timer.Key == key && timer.Due == TimeSpan.FromMilliseconds(IdleMs));
    }

    [Fact]
    public void TimerFired_StaleFireAfterARearm_IsIgnoredUntilTheNewDueTime()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        var record = rig.StartSession();
        rig.Now = At(100);
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));
        rig.Clear();

        rig.Now = At(IdleMs);
        rig.Send(new TimerFired(key));
        Assert.False(ShutdownRaised(rig));

        rig.Now = At(100 + IdleMs);
        rig.Send(new TimerFired(key));
        Assert.True(ShutdownRaised(rig));
    }

    [Fact]
    public void TimerFired_StaleFireAfterACancel_IsIgnored()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.StartSession();
        rig.Clear();
        rig.Now = At(IdleMs + 50);

        rig.Send(new TimerFired(key));

        Assert.False(ShutdownRaised(rig));
        Assert.DoesNotContain(rig.Log, line => line.StartsWith("Error", StringComparison.Ordinal));
    }

    [Fact]
    public void IdleInputs_SessionCountOnlyForNow_ZeroForSocketsJobsAndServices()
    {
        var rig = Rig();
        Assert.True(IdleInputs.Of(rig.State).IsIdle);
        rig.StartSession();

        var inputs = IdleInputs.Of(rig.State);

        Assert.Equal(new IdleInputs(1, 0, 0, 0), inputs);
        Assert.False(inputs.IsIdle);
    }

    [Fact]
    public void Shutdown_CloseSessionsStage_SavesEachSessionActiveWithNoClaim()
    {
        var rig = Rig();
        var first = rig.StartSession();
        var second = rig.StartSession();
        rig.Send(new CliAttached(first.SessionId));
        rig.Clear();

        rig.Shutdown();

        var saves = rig.EffectsOf<Dg.Daemon.Store.SaveSession>().Select(save => save.Session).ToList();
        Assert.Equal([first.SessionId, second.SessionId], saves.Select(saved => saved.SessionId));
        Assert.All(saves, saved => Assert.Equal("active", saved.State));
        Assert.All(saves, saved => Assert.False(saved.CliAttached));
    }

    [Fact]
    public void TimerFired_IdleKeyBeforeTheDueTime_RearmsOnlyTheRemainderAndExitsAtTheDueTime()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.Clear();

        rig.Now = At(IdleMs - 1);
        rig.Send(new TimerFired(key));

        var rearm = Assert.Single(rig.EffectsOf<StartTimer>());
        Assert.Equal((key, TimeSpan.FromMilliseconds(1)), (rearm.Key, rearm.Due));
        Assert.False(ShutdownRaised(rig));
        rig.Now = At(IdleMs);
        rig.Send(new TimerFired(key));
        Assert.True(ShutdownRaised(rig));
    }

    [Fact]
    public void TimerFired_IdleKeyWhileTheDaemonIsShuttingDown_IsIgnored()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.Send(new ShutdownRequested("SIGTERM"));
        rig.Clear();

        rig.Now = At(IdleMs + 1);
        rig.Send(new TimerFired(key));

        Assert.False(ShutdownRaised(rig));
        Assert.Empty(rig.EffectsOf<StartTimer>());
        Assert.DoesNotContain(rig.LogLines, line => line.Contains("idle TTL expired", StringComparison.Ordinal));
    }

    [Fact]
    public void TimerFired_IdleKeyTwiceAtTheDueTime_ExitsOnceAndTheSecondFireIsStale()
    {
        var rig = Rig();
        rig.Send(new Started());
        var key = IdleKeyOf(rig);
        rig.Now = At(IdleMs);

        rig.Send(new TimerFired(key));
        rig.Send(new TimerFired(key));

        Assert.Single(rig.EffectsOf<Raise>(), raise => raise.Message is ShutdownRequested);
    }

    [Fact]
    public void SessionChange_BackToBackStartAndClose_LeavesOneLiveTimerDueAtTheLastChange()
    {
        var rig = Rig();
        rig.Send(new Started());
        var record = rig.StartSession();
        rig.Now = At(80);
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));

        Assert.Equal(At(80 + IdleMs).ToUnixTimeMilliseconds(), rig.State.Sessions.IdleDueAt);
        Assert.Equal(TimeSpan.FromMilliseconds(IdleMs), rig.EffectsOf<StartTimer>().Last().Due);
    }
}
