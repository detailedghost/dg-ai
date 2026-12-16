using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobRunReducerTests
{
    private static string ConfigWith(int jobs)
    {
        var entries = Enumerable
            .Range(1, jobs)
            .Select(i => "\"job-" + i + "\":{\"every\":\"1h\",\"argv\":[\"run\"],\"cwd\":\"/srv\",\"enabled\":true,\"feed\":true}");
        return "{\"jobs\":{" + string.Join(',', entries) + ",\"plain\":{\"every\":\"1h\",\"argv\":[\"run\"],\"cwd\":\"/srv\",\"enabled\":true},\"capped\":{\"every\":\"1h\",\"argv\":[\"run\"],\"cwd\":\"/srv\",\"enabled\":true,\"timeoutMs\":2500}}}";
    }

    private static ReducerHarness Rig(int jobs = 1)
    {
        var config = JsJson.Parse(Encoding.UTF8.GetBytes(ConfigWith(jobs)));
        return new ReducerHarness(TestStates.Start()) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = config } };
    }

    private static StartJobChild Started(ReducerHarness rig, string label) => rig.Effects.OfType<StartJobChild>().Last(start => start.Label == label);

    private static JobRunFinished Finished(StartJobChild start, string stdout = "", int exit = 0, bool timedOut = false, bool truncated = false) =>
        new(start.Label, start.RunId, stdout, exit, timedOut, truncated);

    [Fact]
    public void JobRunRequested_FeedJob_StartsAChildAndAThirtySecondTimeoutAndCountsTheRun()
    {
        var rig = Rig();

        rig.Send(new JobRunRequested("job-1", "id-1"));

        var start = Started(rig, "job-1");
        var timer = Assert.Single(rig.Effects.OfType<StartTimer>());
        Assert.Equal(TimeSpan.FromMilliseconds(DispatchLimits.MaxTimeoutMs), timer.Due);
        Assert.Equal(1, rig.State.Dispatch.DaemonInFlight);
        Assert.True(rig.State.Jobs.IsRunning("job-1"));
        Assert.Equal(start.RunId, rig.State.Jobs.RunIdOf("job-1"));
    }

    [Fact]
    public void JobRunRequested_JobWithAnExplicitTimeout_UsesItAndAJobWithNeitherFeedNorTimeoutHasNone()
    {
        var rig = Rig();

        rig.Send(new JobRunRequested("capped", "id-c"));
        rig.Send(new JobRunRequested("plain", "id-p"));

        var timer = Assert.Single(rig.Effects.OfType<StartTimer>());
        Assert.Equal(TimeSpan.FromMilliseconds(2500), timer.Due);
    }

    [Fact]
    public void JobRunRequested_NinthConcurrentRun_IsRefusedByTheDaemonWideCap()
    {
        var rig = Rig(jobs: 9);

        for (var i = 1; i <= 9; i++)
            rig.Send(new JobRunRequested($"job-{i}", $"id-{i}"));

        Assert.Equal(DispatchLimits.MaxConcurrentDaemonWide, rig.Effects.OfType<StartJobChild>().Count());
        Assert.Equal(DispatchLimits.MaxConcurrentDaemonWide, rig.State.Dispatch.DaemonInFlight);
        Assert.False(rig.State.Jobs.IsRunning("job-9"));
        Assert.Contains(rig.Effects.OfType<WriteLog>(), line => line.Text == "job job-9 skipped: daemon is at capacity (max 8 concurrent invocations)");
    }

    [Fact]
    public void JobRunRequested_WhileTheSameJobRuns_StartsNoSecondChild()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));

        rig.Send(new JobRunRequested("job-1", "id-1"));

        Assert.Single(rig.Effects.OfType<StartJobChild>());
        Assert.Equal(1, rig.State.Dispatch.DaemonInFlight);
    }

    [Fact]
    public void TimerFired_RunTimeout_KillsTheProcessGroupWithTheDispatchGrace()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var start = Started(rig, "job-1");
        var timer = rig.Effects.OfType<StartTimer>().Single();

        rig.Send(new TimerFired(timer.Key));

        Assert.Equal(new KillChild(start.Key, DispatchLimits.KillGraceMs), Assert.Single(rig.Effects.OfType<KillChild>()));
    }

    [Fact]
    public void TimerFired_TimeoutOfAFinishedRun_ChangesNothing()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var timer = rig.Effects.OfType<StartTimer>().Single();
        rig.Send(Finished(Started(rig, "job-1")));

        rig.Send(new TimerFired(timer.Key));

        Assert.Empty(rig.Effects.OfType<KillChild>());
    }

    [Fact]
    public void JobRunFinished_OfARunThatIsGone_ReleasesNothingAndRecordsNothing()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var start = Started(rig, "job-1");
        rig.Send(Finished(start));
        var recorded = rig.Effects.OfType<RecordJobRun>().Count();

        rig.Send(Finished(start));

        Assert.Equal(0, rig.State.Dispatch.DaemonInFlight);
        Assert.Equal(recorded, rig.Effects.OfType<RecordJobRun>().Count());
    }

    [Fact]
    public void JobRunFinished_ForAnEarlierRunIdOfARunningLabel_ChangesNothing()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var start = Started(rig, "job-1");

        rig.Send(new JobRunFinished("job-1", start.RunId - 1, "", 0, false, false));

        Assert.True(rig.State.Jobs.IsRunning("job-1"));
        Assert.Equal(1, rig.State.Dispatch.DaemonInFlight);
    }

    [Fact]
    public void JobRunFinished_PlainSuccess_RecordsExitZeroWithNoErrorAndFreesTheSlot()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("plain", "id-p"));

        rig.Send(Finished(Started(rig, "plain")));

        var record = Assert.Single(rig.Effects.OfType<RecordJobRun>());
        Assert.Equal(("id-p", 0, null), (record.JobId, record.ExitCode, record.Error));
        Assert.Equal(0, rig.State.Dispatch.DaemonInFlight);
        Assert.False(rig.State.Jobs.IsRunning("plain"));
        Assert.Contains(rig.Effects, effect => effect is CancelTimer);
    }

    [Theory]
    [InlineData(3, false, false, "command exited with status 3")]
    [InlineData(1, true, false, "timed out after 30s")]
    [InlineData(1, false, true, "output passed 262144 bytes; command killed")]
    public void JobRunFinished_FailedFeedRun_RecordsExitOneWithTheBunReasonAndInsertsNothing(int exit, bool timedOut, bool truncated, string reason)
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));

        rig.Send(Finished(Started(rig, "job-1"), "{\"id\":\"a\",\"title\":\"t\"}", exit, timedOut, truncated));

        var record = Assert.Single(rig.Effects.OfType<RecordJobRun>());
        Assert.Equal(("id-1", 1, reason), (record.JobId, record.ExitCode, record.Error));
        Assert.Empty(rig.Effects.OfType<InsertFeedItems>());
    }

    [Fact]
    public void JobRunFinished_RunThatCouldNotStart_RecordsTheStartFailureAsTheError()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var start = Started(rig, "job-1");

        rig.Send(new JobRunFinished(start.Label, start.RunId, "", 1, false, false) { FailureReason = "failed to start \"run\": cannot find executable run" });

        var record = Assert.Single(rig.Effects.OfType<RecordJobRun>());
        Assert.Equal((1, "failed to start \"run\": cannot find executable run"), (record.ExitCode, record.Error));
        Assert.Empty(rig.Effects.OfType<InsertFeedItems>());
    }

    [Fact]
    public void JobRunFinished_FeedRunWithBadLine_RecordsTheParseErrorAndInsertsNothing()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));

        rig.Send(Finished(Started(rig, "job-1"), "not json"));

        Assert.Equal("line 1: not valid JSON", Assert.Single(rig.Effects.OfType<RecordJobRun>()).Error);
        Assert.Empty(rig.Effects.OfType<InsertFeedItems>());
    }

    [Fact]
    public void JobRunFinished_FeedRunWithItems_InsertsThemAndRecordsExitZeroOnlyAfterTheInsert()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var start = Started(rig, "job-1");
        var startedAt = rig.State.Jobs.Runs["job-1"].StartedAt;

        rig.Send(Finished(start, "{\"id\":\"a\",\"title\":\"A\"}\n{\"id\":\"b\",\"title\":\"B\"}"));

        var insert = Assert.Single(rig.Effects.OfType<InsertFeedItems>());
        Assert.Equal("id-1", insert.JobId);
        Assert.Equal(startedAt, insert.StartedAt);
        Assert.Equal(["a", "b"], insert.Items.Select(item => item.Fingerprint));
        Assert.Empty(rig.Effects.OfType<RecordJobRun>());

        rig.Send(new FeedItemsInserted(insert, insert.Items, 0));

        var record = Assert.Single(rig.Effects.OfType<RecordJobRun>());
        Assert.Equal(("id-1", startedAt, 0, (string?)null), (record.JobId, record.RanAt, record.ExitCode, record.Error));
    }

    [Fact]
    public void EffectFailed_FeedInsertThrows_RecordsExitOneWithTheReasonAndLogsThatTheJobThrew()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("job-1", "id-1"));
        var startedAt = rig.State.Jobs.Runs["job-1"].StartedAt;
        rig.Send(Finished(Started(rig, "job-1"), "{\"id\":\"a\",\"title\":\"A\"}"));
        var insert = Assert.Single(rig.Effects.OfType<InsertFeedItems>());

        rig.Send(new EffectFailed(insert, "database is locked"));

        var record = Assert.Single(rig.Effects.OfType<RecordJobRun>());
        Assert.Equal(("id-1", startedAt, 1, "database is locked"), (record.JobId, record.RanAt, record.ExitCode, record.Error));
        Assert.Contains(rig.Effects.OfType<WriteLog>(), log => log.Level == DaemonLogLevel.Warn && log.Text == "job job-1 threw: database is locked");
    }

    [Fact]
    public void JobRunFinished_ToString_PrintsNoStdoutText()
    {
        var finished = new JobRunFinished("job-1", 7, "TOKEN=hunter2-secret-output", 0, false, false);

        Assert.DoesNotContain("hunter2", finished.ToString(), StringComparison.Ordinal);
    }
}
