using System.Collections.Immutable;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;
using Dg.Daemon.State;

namespace Dg.Daemon.Store;

public sealed partial class StoreInterpreter
{
    private const string JobArgvDomain = "job-argv";
    private const string JobErrorDomain = "job-error";
    private const string JobStderrDomain = "job-stderr";
    private const string FeedTitleDomain = "feed-title";
    private const string FeedMetaDomain = "feed-meta";
    private const string FeedUrlDomain = "feed-url";

    private IDaemonMessage? RunJobs(IStoreEffect effect) =>
        effect switch
        {
            SyncJobRows sync => new JobRowsSynced(sync, Sync(sync)),
            EnsureJobRow ensure => Ensure(ensure),
            SetJobNextRun next => Acked(next, () => Db.SetJobNextRun(next.JobId, next.NextRunAt)),
            ReadJobSummaries read => new JobSummariesRead(read, Summaries()),
            RecordJobRun record => Acked(record, () => Record(record)),
            InsertFeedItems insert => InsertFeed(insert),
            CountUnreadByJob => new UnreadCounted(Db.CountUnreadByJob()),
            PruneFeedItems prune => new CountResult(prune, Db.PruneFeedItems(prune.Limit)),
            InsertSchedulerNotice notice => InsertAgent(
                new InsertAgentMessage(DispatchLimits.SchedulerSessionId, $"job:{notice.Label}", notice.Recipient, _random.NewUuid(), notice.Body, notice.At)
            ),
            _ => null,
        };

    private byte[] SchedulerAad(string domain, string rowId) => AadFor(domain, DispatchLimits.SchedulerSessionId, rowId);

    private ImmutableArray<JobRowState> Sync(SyncJobRows sync)
    {
        var rows = ImmutableArray.CreateBuilder<JobRowState>(sync.Rows.Length);
        foreach (var declared in sync.Rows)
        {
            var found = Db.JobByLabel(declared.Label);
            if (found is null && declared.Enabled)
                found = Insert(declared, sync.At);
            if (found is not { MovedAt: not null })
            {
                rows.Add(new JobRowState(declared.Label, found?.Id, false, found?.NextRunAt));
                continue;
            }
            if (found.Enabled != declared.Enabled)
                Db.SetJobEnabled(found.Id, declared.Enabled);
            var nextRunAt = found.NextRunAt;
            if (declared.Enabled && ScheduleChanged(declared, found))
            {
                Db.SetJobSchedule(found.Id, declared.IntervalMs, declared.CronExpr, declared.NextAfter);
                nextRunAt = declared.NextAfter;
            }
            rows.Add(new JobRowState(declared.Label, found.Id, true, nextRunAt));
        }
        return rows.MoveToImmutable();
    }

    private JobRowEnsured Ensure(EnsureJobRow ensure)
    {
        var found = Db.JobByLabel(ensure.Row.Label);
        var fresh = found is null;
        found ??= Insert(ensure.Row, ensure.At);
        return new JobRowEnsured(ensure, new JobRowState(ensure.Row.Label, found.Id, found.MovedAt is not null, found.NextRunAt), fresh);
    }

    private static bool ScheduleChanged(JobRowSync declared, RawJobRow row) =>
        declared.CronExpr is null ? row.CronExpr is not null || row.IntervalMs != declared.IntervalMs : row.CronExpr != declared.CronExpr;

    private RawJobRow Insert(JobRowSync declared, DateTimeOffset at)
    {
        var id = _random.NewUuid();
        var argv = _box.EncryptRecord("[]", SchedulerAad(JobArgvDomain, id));
        Db.InsertJobState(id, declared.Label, declared.Cwd, declared.IntervalMs, declared.CronExpr, declared.FirstRunAt, at, argv);
        return Db.JobById(id) ?? throw new InvalidOperationException($"insertJob: job {id} vanished after insert");
    }

    private void Record(RecordJobRun record)
    {
        var error = string.IsNullOrEmpty(record.Error) ? null : _box.EncryptRecord(record.Error, SchedulerAad(JobErrorDomain, record.JobId));
        var stderr = string.IsNullOrEmpty(record.Stderr) ? null : _box.EncryptRecord(record.Stderr, SchedulerAad(JobStderrDomain, record.JobId));
        Db.RecordJobRun(record.JobId, record.RanAt, record.ExitCode, error, stderr);
    }

    private ImmutableArray<JobSummaryRow> Summaries()
    {
        var rows = Db.JobRows();
        var summaries = ImmutableArray.CreateBuilder<JobSummaryRow>(rows.Count);
        foreach (var row in rows)
        {
            var error = row.LastError is { } sealedError
                ? _box.DecryptText(sealedError.Ciphertext, sealedError.Nonce, sealedError.Tag, SchedulerAad(JobErrorDomain, row.Id))
                : null;
            summaries.Add(new JobSummaryRow(row.Label, row.MovedAt, row.NextRunAt, row.LastRunAt, row.LastExitCode, error));
        }
        return summaries.MoveToImmutable();
    }

    private FeedItemsInserted InsertFeed(InsertFeedItems insert)
    {
        var rows = new List<FeedRowInput>(insert.Items.Length);
        foreach (var item in insert.Items)
        {
            var id = _random.NewUuid();
            rows.Add(
                new FeedRowInput(
                    id,
                    item.Fingerprint,
                    _box.EncryptRecord(item.Title, SchedulerAad(FeedTitleDomain, id)),
                    string.IsNullOrEmpty(item.Meta) ? null : _box.EncryptRecord(item.Meta, SchedulerAad(FeedMetaDomain, id)),
                    string.IsNullOrEmpty(item.Url) ? null : _box.EncryptRecord(item.Url, SchedulerAad(FeedUrlDomain, id))
                )
            );
        }
        var inserted = Db.InsertFeedItems(insert.JobId, rows, insert.At);
        var items = ImmutableArray.CreateBuilder<FeedItem>(inserted.Count);
        foreach (var index in inserted)
            items.Add(insert.Items[index]);
        return new FeedItemsInserted(insert, items.MoveToImmutable(), insert.Items.Length - inserted.Count);
    }
}
