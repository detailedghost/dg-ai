using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobFeedRunRecordingTests
{
    private const string Config = """{"jobs":{"feed":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true,"feed":true,"notify":"me"},"plain":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true}}}""";
    private const string TwoItems = "{\"id\":\"a\",\"title\":\"A\"}\n{\"id\":\"b\",\"title\":\"B\"}";

    private static ReducerHarness Rig() =>
        new(TestStates.Start()) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes(Config)) } };

    private static (ReducerHarness Rig, StartJobChild Start, DateTimeOffset StartedAt) Running(string label, string jobId)
    {
        var rig = Rig();
        rig.Send(new JobRunRequested(label, jobId));
        return (rig, rig.Effects.OfType<StartJobChild>().Single(), rig.State.Jobs.Runs[label].StartedAt);
    }

    [Fact]
    public void JobRunFinished_FeedRunWithValidOutput_InsertsWithTheRunStartTimeAndRecordsNothingYet()
    {
        var (rig, start, startedAt) = Running("feed", "id-f");

        rig.Send(new JobRunFinished("feed", start.RunId, TwoItems, 0, false, false));

        var insert = Assert.Single(rig.Effects.OfType<InsertFeedItems>());
        Assert.Equal(startedAt, insert.StartedAt);
        Assert.Equal("id-f", insert.JobId);
        Assert.Empty(rig.Effects.OfType<RecordJobRun>());
    }

    [Fact]
    public void FeedItemsInserted_WithANotify_RecordsExitZeroBeforeTheSchedulerNotice()
    {
        var (rig, start, startedAt) = Running("feed", "id-f");
        rig.Send(new JobRunFinished("feed", start.RunId, TwoItems, 0, false, false));
        var insert = rig.Effects.OfType<InsertFeedItems>().Single();

        rig.Send(new FeedItemsInserted(insert, insert.Items, 0));

        var order = rig.Effects.Where(effect => effect is RecordJobRun or InsertSchedulerNotice).ToList();
        Assert.Equal(new RecordJobRun("id-f", startedAt, 0, null, null), Assert.IsType<RecordJobRun>(order[0]));
        Assert.IsType<InsertSchedulerNotice>(order[1]);
        Assert.Equal(2, order.Count);
    }

    [Fact]
    public void EffectFailed_FeedInsert_RecordsExitOneWithTheReasonAndNeverAnExitZeroRun()
    {
        var (rig, start, startedAt) = Running("feed", "id-f");
        rig.Send(new JobRunFinished("feed", start.RunId, TwoItems, 0, false, false));
        var insert = rig.Effects.OfType<InsertFeedItems>().Single();

        rig.Send(new EffectFailed(insert, "disk I/O error"));

        Assert.Equal(new RecordJobRun("id-f", startedAt, 1, "disk I/O error", null), Assert.Single(rig.Effects.OfType<RecordJobRun>()));
        Assert.Contains(rig.Effects.OfType<WriteLog>(), log => log.Level == DaemonLogLevel.Warn && log.Text == "job feed threw: disk I/O error");
        Assert.DoesNotContain(rig.Effects.OfType<RecordJobRun>(), record => record.ExitCode == 0);
        Assert.Empty(rig.Effects.OfType<InsertSchedulerNotice>());
    }

    [Fact]
    public void JobRunFinished_PlainRun_RecordsExitZeroDirectlyWithTheRunStartTime()
    {
        var (rig, start, startedAt) = Running("plain", "id-p");

        rig.Send(new JobRunFinished("plain", start.RunId, "", 0, false, false));

        Assert.Equal(new RecordJobRun("id-p", startedAt, 0, null, null), Assert.Single(rig.Effects.OfType<RecordJobRun>()));
        Assert.Empty(rig.Effects.OfType<InsertFeedItems>());
    }
}
