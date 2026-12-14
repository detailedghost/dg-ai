using Dg.Daemon.Assets;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sessions;

public sealed class SweepTickTests
{
    private static SessionConfig Config { get; } =
        new()
        {
            SessionTtlMs = 1_000,
            AgentGoneMs = 400,
            CliReattachGraceMs = 1_000,
            ClosedRetentionMs = 600_000,
        };

    private static SessionRig Rig(SessionConfig? config = null) =>
        new(state => state with { Sessions = SessionsState.Empty with { Config = config ?? Config } });

    private static DateTimeOffset At(long ms) => TestStates.Epoch.AddMilliseconds(ms);

    private static void Sweep(SessionRig rig, long atMs)
    {
        rig.Now = At(atMs);
        rig.Send(new SweepTick());
    }

    [Fact]
    public void Sweep_IdleSessionAtTheTtl_IsClosedAsExpiredAndTheTokenIsNoLongerLive()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Clear();

        Sweep(rig, 1_000);

        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(record.SessionId)!.State);
        Assert.Equal("expired", rig.EffectsOf<ArchiveSession>().Single().Reason);
        Assert.False(rig.State.Sessions.TokenIsLive(record.Token.Reveal()));
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void Sweep_SessionBelowTheTtl_IsLeftAlone()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Clear();

        Sweep(rig, 999);

        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(record.SessionId)!.State);
        Assert.Empty(rig.EffectsOf<ArchiveSession>());
    }

    [Fact]
    public void Sweep_AFreshTouch_PostponesTheReapPastTheOriginalWindow()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Now = At(600);
        rig.Send(new SessionTouched(record.SessionId));

        Sweep(rig, 1_000);
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(record.SessionId)!.State);

        Sweep(rig, 1_600);
        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(record.SessionId)!.State);
    }

    [Fact]
    public void Sweep_ReapedSession_StaysResolvableByGetSoItDiffersFromAnUnknownId()
    {
        var rig = Rig();
        var record = rig.StartSession();

        Sweep(rig, 1_000);

        Assert.NotNull(rig.State.Sessions.Get(record.SessionId));
        Assert.Null(rig.State.Sessions.Get("never-seen"));
    }

    [Fact]
    public void Sweep_Reap_WritesNoSessionFileAndOnlyTheAllowedEffects()
    {
        var rig = Rig();
        rig.StartSession();
        rig.Clear();

        Sweep(rig, 1_000);

        Assert.All(
            rig.Effects,
            effect => Assert.True(
                effect is ArchiveSession or RemoveSessionToken or Raise or WriteLog or WalPageCount or MaintainArchive or PruneAgentMessages or PruneMessages or PruneFeedItems or StartTimer or CancelTimer or PruneSessionAssets,
                effect.GetType().Name
            )
        );
    }

    [Fact]
    public void Sweep_ClosedRecord_IsKeptInsideTheRetentionWindowAndEvictedByALaterSweep()
    {
        var rig = Rig();
        var record = rig.StartSession();
        Sweep(rig, 1_000);

        Sweep(rig, 1_000 + 599_999);
        Assert.NotNull(rig.State.Sessions.Get(record.SessionId));

        Sweep(rig, 1_000 + 600_000);
        Assert.Null(rig.State.Sessions.Get(record.SessionId));
    }

    [Fact]
    public void Sweep_ClaimedSessionThroughAQuietGap_ReleasesTheClaimOnceAndRaisesAgentGoneOnce()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Now = At(100);
        rig.Send(new CliAttached(record.SessionId));
        rig.Now = At(200);
        rig.Send(new CliQuiet(record.SessionId));
        rig.Clear();

        Sweep(rig, 1_100);
        Assert.True(rig.State.Sessions.Get(record.SessionId)!.CliAttached);
        Assert.DoesNotContain(rig.EffectsOf<Raise>(), raise => raise.Message is AgentGone);

        Sweep(rig, 1_200);
        var released = rig.State.Sessions.Get(record.SessionId)!;
        Assert.False(released.CliAttached);
        Assert.Equal(At(1_200).ToUnixTimeMilliseconds(), released.CliDetachedAt);
        Assert.Single(rig.EffectsOf<Raise>(), raise => raise.Message is AgentGone);

        Sweep(rig, 1_300);
        Assert.Single(rig.EffectsOf<Raise>(), raise => raise.Message is AgentGone);
    }

    [Fact]
    public void Sweep_DetachedSession_IsReapedAfterTheAgentGoneGraceEvenWhenTouched()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Send(new CliAttached(record.SessionId));
        rig.Send(new CliQuiet(record.SessionId));
        Sweep(rig, 1_000);
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(record.SessionId)!.State);
        rig.Now = At(1_300);
        rig.Send(new SessionTouched(record.SessionId));

        Sweep(rig, 1_399);
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(record.SessionId)!.State);

        Sweep(rig, 1_400);
        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(record.SessionId)!.State);
    }

    [Fact]
    public void Sweep_CliReattachBeforeTheGraceEnds_ClearsTheQuietClockSoTheGapDoesNotAccumulate()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Send(new CliAttached(record.SessionId));
        rig.Now = At(100);
        rig.Send(new CliQuiet(record.SessionId));
        rig.Now = At(900);
        rig.Send(new CliAttached(record.SessionId));
        rig.Now = At(950);
        rig.Send(new CliQuiet(record.SessionId));

        Sweep(rig, 1_900);
        Assert.True(rig.State.Sessions.Get(record.SessionId)!.CliAttached);

        Sweep(rig, 1_950);
        Assert.False(rig.State.Sessions.Get(record.SessionId)!.CliAttached);
    }

    [Fact]
    public void Sweep_SessionWithALiveClaimAndNoQuietClock_IsNeverReaped()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.Send(new CliAttached(record.SessionId));

        Sweep(rig, 50_000);

        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(record.SessionId)!.State);
    }

    [Fact]
    public void Started_ArmsTheSweepTimerAtTheShorterOfTheSessionTtlAndSixtySeconds()
    {
        var shortTtl = Rig(Config with { SessionTtlMs = 200 });
        shortTtl.Send(new Started());
        var longTtl = Rig(Config with { SessionTtlMs = 86_400_000 });
        longTtl.Send(new Started());

        Assert.Contains(shortTtl.EffectsOf<StartTimer>(), timer => timer.Due == TimeSpan.FromMilliseconds(200));
        Assert.Contains(longTtl.EffectsOf<StartTimer>(), timer => timer.Due == TimeSpan.FromMilliseconds(60_000));
    }

    [Fact]
    public void TimerFired_SweepKey_RunsASweepAndArmsTheTimerAgain()
    {
        var rig = Rig(Config with { SessionTtlMs = 200 });
        var record = rig.StartSession();
        rig.Send(new Started());
        var key = rig.EffectsOf<StartTimer>().Single(timer => timer.Due == TimeSpan.FromMilliseconds(200)).Key;
        rig.Clear();
        rig.Now = At(250);

        rig.Send(new TimerFired(key));

        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(record.SessionId)!.State);
        Assert.Contains(rig.EffectsOf<StartTimer>(), timer => timer.Key == key && timer.Due == TimeSpan.FromMilliseconds(200));
    }

    [Fact]
    public void Sweep_ArchiveMaintenance_UsesTheConfiguredCapsAndTheWalPageCount()
    {
        var rig = Rig(Config with { ArchiveMaxRows = 7, ArchiveTtlMs = 12_345 });
        rig.WalPages = 1_500;

        Sweep(rig, 10);

        var maintain = rig.EffectsOf<MaintainArchive>().Single();
        Assert.Equal(7, maintain.MaxRows);
        Assert.Equal(12_345, maintain.TtlMs);
        Assert.Equal(1_500, maintain.WalPages);
        Assert.Equal(At(10), maintain.At);
    }

    [Fact]
    public void Sweep_PrunedArchivedSessions_LogOneLineWithBothCounts()
    {
        var rig = Rig();
        rig.ArchivePruned = new ArchivePruneCounts(2, 5);

        Sweep(rig, 10);

        Assert.Contains("pruned 2 archived session(s) and 5 message row(s)", rig.LogLines);
    }

    [Fact]
    public void Sweep_NothingPruned_LogsNoPruneLine()
    {
        var rig = Rig();
        rig.ArchivePruned = new ArchivePruneCounts(0, 3);

        Sweep(rig, 10);

        Assert.DoesNotContain(rig.LogLines, line => line.StartsWith("pruned", StringComparison.Ordinal));
    }

    [Fact]
    public void Sweep_MessageRowPrune_RunsOnTheFirstSweepAtOrAfterOneHourAndNotBefore()
    {
        var rig = Rig();
        rig.Send(new Started());
        const long Hour = 3_600_000;

        Sweep(rig, 60_000);
        Sweep(rig, Hour - 1);
        Assert.Empty(rig.EffectsOf<PruneMessages>());

        Sweep(rig, Hour);
        var prune = rig.EffectsOf<PruneMessages>().Single();
        Assert.Equal(StoreLimits.MessageRetentionRowLimit, prune.Limit);

        Sweep(rig, Hour + 60_000);
        Assert.Single(rig.EffectsOf<PruneMessages>());

        Sweep(rig, Hour + Hour);
        Assert.Equal(2, rig.EffectsOf<PruneMessages>().Count());
    }

    [Fact]
    public void Sweep_MessageRowPrune_MeasuresTheHourFromTheLastRunNotFromTheStart()
    {
        var rig = Rig();
        rig.Send(new Started());
        const long Hour = 3_600_000;
        Sweep(rig, Hour + 5_000);

        Sweep(rig, (2 * Hour) + 4_999);
        Assert.Single(rig.EffectsOf<PruneMessages>());

        Sweep(rig, (2 * Hour) + 5_000);
        Assert.Equal(2, rig.EffectsOf<PruneMessages>().Count());
    }

    [Fact]
    public void Sweep_RowsPrunedByTheHourlyRun_LogTheRetentionLine()
    {
        var rig = Rig();
        rig.Send(new Started());
        rig.MessagesPruned = 12;

        Sweep(rig, 3_600_000);

        Assert.Contains($"pruned 12 message(s) past the {StoreLimits.MessageRetentionRowLimit}-row per-session cap", rig.LogLines);
    }

    [Fact]
    public void Sweep_AgentMessagePrune_RunsOnTheFirstSweepAtOrAfterOneHourAndNotBefore()
    {
        var rig = Rig();
        rig.Send(new Started());
        const long Hour = 3_600_000;

        Sweep(rig, 60_000);
        Sweep(rig, Hour - 1);
        Assert.Empty(rig.EffectsOf<PruneAgentMessages>());

        Sweep(rig, Hour);
        Assert.Single(rig.EffectsOf<PruneAgentMessages>());

        Sweep(rig, Hour + 60_000);
        Assert.Single(rig.EffectsOf<PruneAgentMessages>());

        Sweep(rig, Hour + Hour);
        Assert.Equal(2, rig.EffectsOf<PruneAgentMessages>().Count());
    }

    [Fact]
    public void Sweep_AgentMessagePrune_RunsInTheSameGateAsTheMessageRowPrune()
    {
        var rig = Rig();
        rig.Send(new Started());

        Sweep(rig, 3_600_000);

        Assert.Single(rig.EffectsOf<PruneAgentMessages>());
        Assert.Single(rig.EffectsOf<PruneMessages>());
    }

    [Fact]
    public void Sweep_FeedItemPrune_RunsInTheSameHourlyGateWithTheRetentionLimitAndNotBefore()
    {
        var rig = Rig();
        rig.Send(new Started());

        Sweep(rig, 3_600_000 - 1);
        Assert.Empty(rig.EffectsOf<PruneFeedItems>());

        Sweep(rig, 3_600_000);
        Assert.Equal(2_000, rig.EffectsOf<PruneFeedItems>().Single().Limit);

        Sweep(rig, 3_600_000 + 60_000);
        Assert.Single(rig.EffectsOf<PruneFeedItems>());
    }

    [Fact]
    public void Sweep_AgentRowsPruned_LogTheRetentionLine()
    {
        var rig = Rig();
        rig.Send(new Started());
        rig.AgentMessagesPruned = 4;

        Sweep(rig, 3_600_000);

        Assert.Contains(
            $"pruned 4 agent message(s) past the {StoreLimits.AgentMessageRetentionDays}-day retention window",
            rig.LogLines
        );
    }

    [Fact]
    public void Sweep_NoAgentRowsPruned_LogsNoAgentPruneLine()
    {
        var rig = Rig();
        rig.Send(new Started());

        Sweep(rig, 3_600_000);

        Assert.DoesNotContain(rig.LogLines, line => line.Contains("agent message(s)", StringComparison.Ordinal));
    }

    [Fact]
    public void Sweep_StaleAgentRow_IsKeptBeforeTheHourlyGateAndPrunedAtItWhileAFreshRowStays()
    {
        using var sockets = new SocketRig(realStore: true, configure: state => state with { Sessions = SessionsState.Empty with { Config = Config } });
        var rig = sockets.Rig;
        rig.Send(new Started());
        const long Hour = 3_600_000;
        var stale = TestStates.Epoch.AddDays(-8);
        sockets.Store.InsertAgentMessage("s-a", "alpha", "beta", "stale", "x", stale);
        sockets.Store.InsertAgentMessage("s-a", "alpha", "beta", "fresh", "x", TestStates.Epoch);
        using var raw = RawDb.Open(sockets.Store.Home.DbPath);

        Sweep(rig, Hour - 1);
        Assert.Equal(2, RawDb.Count(raw, "SELECT COUNT(*) FROM agent_messages"));

        Sweep(rig, Hour);
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM agent_messages"));
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM agent_messages WHERE id = 'fresh'"));
        Assert.Contains(
            $"pruned 1 agent message(s) past the {StoreLimits.AgentMessageRetentionDays}-day retention window",
            rig.LogLines
        );
    }

    [Fact]
    public void TimerFired_StaleSweepKeyAfterANewArm_RunsOneMoreSweepAndRearmsOnce()
    {
        var rig = Rig(Config with { SessionTtlMs = 200 });
        rig.Send(new Started());
        var key = rig.EffectsOf<StartTimer>().Single(timer => timer.Due == TimeSpan.FromMilliseconds(200)).Key;
        rig.Send(new TimerFired(key));
        rig.Send(new TimerFired(key));
        rig.Clear();

        rig.Send(new TimerFired(key));

        Assert.Single(rig.EffectsOf<StartTimer>(), timer => timer.Key == key);
        Assert.DoesNotContain(rig.Log, line => line.StartsWith("Error", StringComparison.Ordinal));
    }

    [Fact]
    public void TimerFired_SweepKeyBeforeTheDaemonStarted_IsIgnored()
    {
        var rig = Rig();

        rig.Send(new TimerFired(SessionsReducer.SweepKey));

        Assert.Empty(rig.EffectsOf<StartTimer>());
        Assert.Empty(rig.EffectsOf<Raise>());
    }

    [Fact]
    public void TimerFired_SweepKeyWhileTheDaemonIsShuttingDown_RunsNoSweepAndArmsNoTimer()
    {
        var rig = Rig();
        rig.Send(new Started());
        rig.StartSession();
        rig.Send(new ShutdownRequested("SIGTERM"));
        rig.Clear();

        rig.Now = At(5_000);
        rig.Send(new TimerFired(SessionsReducer.SweepKey));

        Assert.Empty(rig.EffectsOf<StartTimer>());
        Assert.DoesNotContain(rig.EffectsOf<Raise>(), raise => raise.Message is SweepTick);
        Assert.Empty(rig.EffectsOf<ArchiveSession>());
    }

    [Fact]
    public void TimerFired_SweepKey_RunsTheSweepAtTheTimeOfTheMessageNotTheTimeOfTheArm()
    {
        var rig = Rig();
        rig.Send(new Started());
        var record = rig.StartSession();
        rig.Clear();

        rig.Now = At(Config.SessionTtlMs - 1);
        rig.Send(new TimerFired(SessionsReducer.SweepKey));
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(record.SessionId)!.State);

        rig.Now = At(Config.SessionTtlMs);
        rig.Send(new TimerFired(SessionsReducer.SweepKey));
        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(record.SessionId)!.State);
    }

    [Fact]
    public void Sweep_ArchiveSessionFails_KeepsTheTokenFileAndAnnouncesNoClosure()
    {
        var rig = Rig();
        var record = rig.StartSession();
        rig.FailStore = static effect => effect is ArchiveSession;
        rig.Clear();

        Sweep(rig, 1_000);

        Assert.Empty(rig.EffectsOf<RemoveSessionToken>());
        Assert.DoesNotContain(rig.EffectsOf<Raise>(), raise => raise.Message is SessionClosed or SessionsChanged);
        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(record.SessionId)!.State);
    }

    [Fact]
    public void Sweep_TwoHundredExpiredSessionsOnOneTick_ClosesAllWithinTheDepthCut()
    {
        var rig = Rig();
        var ids = Enumerable.Range(0, 200).Select(_ => rig.StartSession().SessionId).ToList();
        rig.Clear();

        Sweep(rig, 1_000);

        Assert.DoesNotContain(rig.Log, line => line.Contains("turn depth exceeded", StringComparison.Ordinal));
        Assert.All(ids, id => Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(id)!.State));
        Assert.Equal(200, rig.EffectsOf<RemoveSessionToken>().Count());
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void Sweep_ClaimReleaseSaveFails_AnnouncesNothingForThatSessionAndStopsTheRestOfTheSweep()
    {
        var rig = Rig();
        var claimed = rig.StartSession();
        var idle = rig.StartSession();
        rig.Now = At(100);
        rig.Send(new CliAttached(claimed.SessionId));
        rig.Now = At(200);
        rig.Send(new CliQuiet(claimed.SessionId));
        rig.FailStore = static effect => effect is SaveSession;
        rig.Clear();

        Sweep(rig, 1_200);

        Assert.DoesNotContain(rig.EffectsOf<Raise>(), raise => raise.Message is AgentGone or SessionsChanged);
        Assert.Empty(rig.EffectsOf<ArchiveSession>());
        Assert.Empty(rig.EffectsOf<RemoveSessionToken>());
        Assert.Empty(rig.EffectsOf<WalPageCount>());
        Assert.Empty(rig.EffectsOf<MaintainArchive>());
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(idle.SessionId)!.State);
        Assert.Null(rig.State.Sessions.Maintenance);
    }
}
