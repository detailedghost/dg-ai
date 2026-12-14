using System.Collections.Immutable;
using System.Text;
using Dg.Daemon.Jobs;
using Dg.Daemon.State;

namespace Dg.Daemon.Store;

/// <summary>What one tick knows of a declared scheduled job; the store inserts, enables and reschedules its row from it.</summary>
public sealed record JobRowSync(string Label, string Cwd, bool Enabled, double? IntervalMs, string? CronExpr, string FirstRunAt, string NextAfter)
{
    public required JobEntry Entry { get; init; }
}

/// <summary>The scheduled_jobs row of a label after the sync; JobId is null when there is no row.</summary>
public sealed record JobRowState(string Label, string? JobId, bool Moved, string? NextRunAt);

/// <summary>The dashboard fields of one scheduled_jobs row; LastError is decrypted.</summary>
public sealed record JobSummaryRow(string Label, string? MovedAt, string NextRunAt, string? LastRunAt, long? LastExitCode, string? LastError)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Label = ").Append(Label);
        return true;
    }
}

public sealed record SyncJobRows(ImmutableArray<JobRowSync> Rows, DateTimeOffset At) : IStoreEffect;

public sealed record JobRowsSynced(SyncJobRows Effect, ImmutableArray<JobRowState> Rows) : IDaemonMessage;

/// <summary>stateRow of runner.ts for a run on request: the row of the label, inserted when there is none.</summary>
public sealed record EnsureJobRow(JobRowSync Row, DateTimeOffset At) : IStoreEffect
{
    public long RequestId { get; init; }
}

public sealed record JobRowEnsured(EnsureJobRow Effect, JobRowState Row, bool Fresh) : IDaemonMessage;

public sealed record SetJobNextRun(string JobId, string NextRunAt) : IStoreEffect;

public sealed record ReadJobSummaries : IStoreEffect
{
    public long RequestId { get; init; }

    /// <summary>Answer the status row of this label alone.</summary>
    public string? Only { get; init; }
}

public sealed record JobSummariesRead(ReadJobSummaries Effect, ImmutableArray<JobSummaryRow> Rows) : IDaemonMessage;

public sealed record RecordJobRun(string JobId, DateTimeOffset RanAt, int ExitCode, string? Error, string? Stderr) : IStoreEffect
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("JobId = ").Append(JobId).Append(", ExitCode = ").Append(ExitCode);
        return true;
    }
}

public sealed record InsertFeedItems(string JobId, ImmutableArray<FeedItem> Items, DateTimeOffset At) : IStoreEffect
{
    public string Label { get; init; } = "";

    public string? Notify { get; init; }

    public DateTimeOffset StartedAt { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("JobId = ").Append(JobId).Append(", Items = ").Append(Items.Length);
        return true;
    }
}

public sealed record FeedItemsInserted(InsertFeedItems Effect, ImmutableArray<FeedItem> Inserted, int Duplicates) : IDaemonMessage
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("JobId = ").Append(Effect.JobId).Append(", Inserted = ").Append(Inserted.Length).Append(", Duplicates = ").Append(Duplicates);
        return true;
    }
}

public sealed record CountUnreadByJob : IStoreEffect;

public sealed record UnreadCounted(IReadOnlyDictionary<string, long> Counts) : IDaemonMessage;

public sealed record PruneFeedItems(int Limit) : IStoreEffect;

/// <summary>One agent_messages row from the scheduler session; the store makes its id.</summary>
public sealed record InsertSchedulerNotice(string Label, string Recipient, string Body, DateTimeOffset At) : IStoreEffect
{
    public int Count { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Label = ").Append(Label).Append(", Recipient = ").Append(Recipient);
        return true;
    }
}
