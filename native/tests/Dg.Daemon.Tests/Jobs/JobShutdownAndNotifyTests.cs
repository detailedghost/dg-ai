using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobShutdownAndNotifyTests
{
    private const string Config = """{"jobs":{"nightly":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true,"feed":true,"notify":"me"}}}""";

    private static MessageFacts FactsAt(DateTimeOffset now, string? config = Config) =>
        new(now) { JobsConfig = config is null ? null : JsJson.Parse(Encoding.UTF8.GetBytes(config)) };

    private static ReducerHarness Rig() => new(TestStates.Start()) { Facts = FactsAt(TestStates.Epoch) };

    [Fact]
    public void IdleFired_WithAnEnabledScheduledJob_DoesNotShutTheDaemonDown()
    {
        var rig = new ReducerHarness(TestStates.Start()) { Facts = FactsAt(TestStates.Epoch, config: null) };
        rig.Send(new Started());
        var due = rig.State.Sessions.IdleDueAt!.Value;
        rig.Facts = FactsAt(DateTimeOffset.FromUnixTimeMilliseconds(due + 1));

        rig.Send(new TimerFired(SessionsReducer.IdleKey));

        Assert.Null(rig.State.Shutdown.Stage);
        Assert.DoesNotContain(rig.Effects.OfType<Raise>(), raise => raise.Message is ShutdownRequested);
    }

    [Fact]
    public void Shutdown_WithARunningScheduledJob_KillsItInTheStopJobsStageAndExitsOnlyAfterTheLastStage()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("nightly", "id-1"));
        var start = rig.Effects.OfType<StartJobChild>().Single();

        rig.Send(new ShutdownRequested("SIGTERM"));

        Assert.Equal(ShutdownStage.StopJobs, rig.State.Shutdown.Stage);
        Assert.Equal(new KillChild(start.Key, DispatchLimits.KillGraceMs), Assert.Single(rig.Effects.OfType<KillChild>()));
        Assert.DoesNotContain(rig.Effects, effect => effect is ExitProcess);

        rig.Send(new JobRunFinished("nightly", start.RunId, "", 1, true, false));

        Assert.NotEqual(ShutdownStage.StopJobs, rig.State.Shutdown.Stage);
        Assert.Equal("stopped by the owner", rig.Effects.OfType<RecordJobRun>().Single().Error);
        for (var step = 0; step < 16 && rig.State.Shutdown.Stage is { } stage && stage != ShutdownStage.Exit; step++)
        {
            Assert.DoesNotContain(rig.Effects, effect => effect is ExitProcess);
            rig.Send(new ShutdownStageDone(stage));
        }
        Assert.Single(rig.Effects.OfType<ExitProcess>());
    }

    [Fact]
    public void Shutdown_JobThatNeverReportsItsExit_LeavesTheStageWhenTheStopGraceTimerFires()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("nightly", "id-1"));
        rig.Send(new ShutdownRequested("SIGTERM"));
        var grace = rig.Effects.OfType<StartTimer>().Single(timer => timer.Key == JobKeys.StopGrace);

        rig.Send(new TimerFired(grace.Key));

        Assert.NotEqual(ShutdownStage.StopJobs, rig.State.Shutdown.Stage);
    }

    [Fact]
    public void JobRunFinished_StopKillThatAlsoLooksLikeATimeout_RecordsStoppedByTheOwner()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("nightly", "id-1"));
        var start = rig.Effects.OfType<StartJobChild>().Single();
        rig.Send(new StopAllJobs());

        rig.Send(new JobRunFinished("nightly", start.RunId, "", 1, TimedOut: true, OutputTruncated: false));

        Assert.Equal("stopped by the owner", rig.Effects.OfType<RecordJobRun>().Single().Error);
    }

    [Fact]
    public void FeedItemsInserted_ForAJobWithNotify_InsertsOneSchedulerNoticeWithTheBunBody()
    {
        var rig = Rig();
        var insert = new InsertFeedItems("id-1", [new FeedItem("a", "first", null, null), new FeedItem("b", "second", null, null)], TestStates.Epoch)
        {
            Label = "nightly",
            Notify = "me",
        };

        rig.Send(new FeedItemsInserted(insert, insert.Items, 0));

        var notice = Assert.Single(rig.Effects.OfType<InsertSchedulerNotice>());
        Assert.Equal(("nightly", "me", JobNotify.Body("nightly", ["first", "second"])), (notice.Label, notice.Recipient, notice.Body));
    }

    [Fact]
    public void FeedItemsInserted_NothingNew_SendsNoNotice()
    {
        var rig = Rig();
        var insert = new InsertFeedItems("id-1", [new FeedItem("a", "first", null, null)], TestStates.Epoch) { Label = "nightly", Notify = "me" };

        rig.Send(new FeedItemsInserted(insert, [], 1));

        Assert.Empty(rig.Effects.OfType<InsertSchedulerNotice>());
    }

    [Fact]
    public void Started_ArmsTheJobTickAndTheTickSyncsTheDeclaredRows()
    {
        var rig = Rig();

        rig.Send(new Started());

        Assert.Contains(rig.Effects.OfType<StartTimer>(), timer => timer.Key == JobKeys.Tick);
        var sync = Assert.Single(rig.Effects.OfType<SyncJobRows>());
        Assert.Equal("nightly", Assert.Single(sync.Rows).Label);
    }

    [Fact]
    public void JobTick_ScheduleWithNoRun_WarnsOnceAcrossTicks()
    {
        const string never = """{"jobs":{"never":{"schedule":"0 0 30 2 *","argv":["run"],"cwd":"/srv"}}}""";
        var rig = new ReducerHarness(TestStates.Start()) { Facts = FactsAt(TestStates.Epoch, never) };

        rig.Send(new JobTick());
        rig.Facts = FactsAt(TestStates.Epoch.AddMilliseconds(30_001), never);
        rig.Send(new JobTick());

        Assert.Single(rig.State.Jobs.Warned);
    }

    [Fact]
    public void JobRowsSynced_DueRow_LaunchesTheRunAndMovesNextRunAt()
    {
        var rig = Rig();
        rig.Send(new JobTick());
        var sync = rig.Effects.OfType<SyncJobRows>().Single();

        rig.Send(new JobRowsSynced(sync, [new JobRowState("nightly", "id-1", true, "2026-03-14T08:00:00.000Z")]));

        Assert.True(rig.State.Jobs.IsRunning("nightly"));
        Assert.Equal("2026-03-14T10:00:00.000Z", Assert.Single(rig.Effects.OfType<SetJobNextRun>()).NextRunAt);
    }

    [Fact]
    public void EffectFailed_StartJobChildOfAScheduledRun_RecordsTheFailureAndFreesTheRun()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("nightly", "id-1"));
        var start = rig.Effects.OfType<StartJobChild>().Single();

        rig.Send(new EffectFailed(start, "preflight threw"));

        Assert.False(rig.State.Jobs.IsRunning("nightly"));
        Assert.Equal("preflight threw", rig.Effects.OfType<RecordJobRun>().Single().Error);
    }
}
