using System.Collections.Immutable;
using System.Globalization;
using Dg.Core.Json;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Jobs;

namespace Dg.Daemon.Tests.Store;

public sealed class JobFeedStoreTests : IDisposable
{
    private readonly StoreHome _home = new();

    public void Dispose() => _home.Dispose();

    private static ImmutableArray<FeedItem> Items(params string[] ids) => [.. ids.Select(id => new FeedItem(id, $"title {id}", null, null))];

    private void InsertJob(string id, string label, string nextRunAt = "2026-03-14T09:00:00.000Z")
    {
        using var raw = RawDb.Open(_home.DbPath, readOnly: false);
        RawDb.Run(
            raw,
            $"INSERT INTO scheduled_jobs (id, label, created_at, argv_ciphertext, argv_iv, argv_tag, cwd, interval_ms, enabled, next_run_at, moved_at) "
                + $"VALUES ('{id}', '{label}', '2026-03-01T00:00:00.000Z', x'00', x'00', x'00', '/srv', 3600000, 1, '{nextRunAt}', '2026-03-01T00:00:00.000Z')"
        );
    }

    private long Count(string sql)
    {
        using var raw = RawDb.Open(_home.DbPath);
        return RawDb.Count(raw, sql);
    }

    public static TheoryData<string> FeedRows => JobFixtures.Names("feed", "feed");

    [Fact]
    public void FeedRun_InsertThrowsInTheRealStore_RecordsExitOneAndLogsThatTheJobThrew()
    {
        using var rig = StoreRig.Open(_home);
        InsertJob("id-1", "job-1");
        using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
            RawDb.Run(raw, "DROP TABLE feed_items");
        var config = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes("""{"jobs":{"job-1":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true,"feed":true}}}"""));
        var harness = new ReducerHarness(TestStates.Start(), interpreters: [rig.Interpreter]) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = config } };
        harness.Send(new JobRunRequested("job-1", "id-1"));
        var start = harness.Effects.OfType<StartJobChild>().Single();

        harness.Send(new JobRunFinished(start.Label, start.RunId, "{\"id\":\"a\",\"title\":\"A\"}", 0, false, false));

        Assert.Single(harness.Effects.OfType<InsertFeedItems>());
        var record = Assert.Single(harness.Effects.OfType<RecordJobRun>());
        Assert.Equal(1, record.ExitCode);
        Assert.Contains("feed_items", record.Error, StringComparison.Ordinal);
        Assert.Contains(harness.Effects.OfType<WriteLog>(), log => log.Level == DaemonLogLevel.Warn && log.Text.StartsWith("job job-1 threw: ", StringComparison.Ordinal));
        Assert.Equal(1, Count("SELECT COUNT(*) FROM scheduled_jobs WHERE id = 'id-1' AND last_exit_code = 1"));
    }

    [Theory]
    [MemberData(nameof(FeedRows))]
    public void FeedScenario_FixtureRow_GivesTheBunInsertDedupeUnreadAndPruneResults(string rowName)
    {
        var row = JobFixtures.Row("feed", rowName);
        using var rig = StoreRig.Open(_home);
        var labels = row.List("jobs").Select(job => job.AsString()).ToList();
        foreach (var label in labels)
            InsertJob($"id-{label}", label);
        var steps = row.List("steps");
        var expected = row.List("expect");

        for (var index = 0; index < steps.Count; index++)
        {
            var step = steps[index];
            var want = expected[index];
            switch (step.Text("op"))
            {
                case "insert":
                    var items = step.List("items").Select(item => new FeedItem(item.Text("fingerprint"), item.Text("title"), item.TextOrNull("meta"), item.TextOrNull("url"))).ToImmutableArray();
                    var inserted = rig.Run<FeedItemsInserted>(new InsertFeedItems($"id-{step.Text("job")}", items, rig.Now));
                    Assert.Equal(want.List("inserted").Select(item => item.AsString()), inserted.Inserted.Select(item => item.Fingerprint));
                    Assert.Equal(want.Long("duplicates"), inserted.Duplicates);
                    break;
                case "markRead":
                    using (var raw = RawDb.Open(_home.DbPath, readOnly: false))
                        RawDb.Run(raw, $"UPDATE feed_items SET read_at = '2026-03-14T09:00:00.000Z' WHERE job_id = 'id-{step.Text("job")}' AND fingerprint = '{step.Text("fingerprint")}'");
                    break;
                case "unread":
                    var counted = rig.Run<UnreadCounted>(new CountUnreadByJob());
                    Assert.Equal(
                        want.At("counts").Properties.ToDictionary(pair => $"id-{pair.Key}", pair => (long)pair.Value.AsNumber()),
                        counted.Counts.ToDictionary(pair => pair.Key, pair => pair.Value)
                    );
                    break;
                case "prune":
                    Assert.Equal(want.Long("removed"), rig.Run<CountResult>(new PruneFeedItems((int)step.Long("limit"))).Count);
                    AssertRemaining(want.At("remaining"));
                    break;
            }
        }
    }

    private void AssertRemaining(JsValue remaining)
    {
        using var raw = RawDb.Open(_home.DbPath);
        foreach (var (label, fingerprints) in remaining.Properties)
        {
            var rows = RawDb.Rows(raw, $"SELECT fingerprint FROM feed_items WHERE job_id = 'id-{label}' ORDER BY seq ASC");
            Assert.Equal(fingerprints.Items.Select(item => item.AsString()), rows.Select(found => found["fingerprint"][2..]));
        }
    }

    [Fact]
    public void RecordJobRun_Success_StoresRunTimeAndExitZeroWithNoErrorAndKeepsNextRunAt()
    {
        using var rig = StoreRig.Open(_home);
        InsertJob("job-a", "alpha", nextRunAt: "2026-03-14T10:00:00.000Z");

        rig.Run<StoreAcked>(new RecordJobRun("job-a", rig.Now, 0, null, null));

        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(rig.Now.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture), RawDb.Scalar(raw, "SELECT last_run_at FROM scheduled_jobs WHERE id = 'job-a'"));
        Assert.Equal(0, RawDb.Count(raw, "SELECT last_exit_code FROM scheduled_jobs WHERE id = 'job-a'"));
        Assert.Equal(0, RawDb.Count(raw, "SELECT COUNT(*) FROM scheduled_jobs WHERE id = 'job-a' AND last_error_ciphertext IS NOT NULL"));
        Assert.Equal("2026-03-14T10:00:00.000Z", RawDb.Scalar(raw, "SELECT next_run_at FROM scheduled_jobs WHERE id = 'job-a'"));
    }

    [Fact]
    public void RecordJobRun_Failure_StoresTheErrorEncryptedNotInPlainText()
    {
        using var rig = StoreRig.Open(_home);
        InsertJob("job-a", "alpha");

        rig.Run<StoreAcked>(new RecordJobRun("job-a", rig.Now, 1, "command exited with status 3", "boom on stderr"));

        using var raw = RawDb.Open(_home.DbPath);
        Assert.Equal(1, RawDb.Count(raw, "SELECT last_exit_code FROM scheduled_jobs WHERE id = 'job-a'"));
        Assert.Equal(1, RawDb.Count(raw, "SELECT COUNT(*) FROM scheduled_jobs WHERE id = 'job-a' AND last_error_ciphertext IS NOT NULL AND last_stderr_ciphertext IS NOT NULL"));
        Assert.Equal(0, RawDb.Count(raw, "SELECT COUNT(*) FROM scheduled_jobs WHERE CAST(last_error_ciphertext AS TEXT) LIKE '%status 3%'"));
    }

    [Fact]
    public void InsertAgentMessage_FromTheSchedulerSession_StoresOneRowForTheNotifiedIdentity()
    {
        using var rig = StoreRig.Open(_home);
        var body = JobNotify.Body("nightly", ["a new thing"]);

        rig.InsertAgentMessage(DispatchLimits.SchedulerSessionId, "job:nightly", "me", "am-job-1", body);

        Assert.Equal(
            1,
            Count("SELECT COUNT(*) FROM agent_messages WHERE sender_session_id = '__scheduler__' AND sender_identity = 'job:nightly' AND recipient_identity = 'me'")
        );
        Assert.Equal(body, rig.ClaimNextAgentMessage("me", "s-me")!.Body);
    }
}
