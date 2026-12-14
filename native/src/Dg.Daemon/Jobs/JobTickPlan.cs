using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Jobs;

public enum JobTickKind
{
    NotDue,
    SkippedRunning,
    Denied,
    Run,
}

/// <summary>One job of a tick: Kind, the next_run_at to store (null keeps the row) and the dispatch state after the admission.</summary>
public sealed record JobTickDecision(JobTickKind Kind, string? NextRunAt, DispatchState Dispatch, string? Reason = null);

/// <summary>The due rule of jobs/runner.ts tick: the ISO text compare, the in-progress skip and the daemon-wide admission.</summary>
public static class JobTickPlan
{
    public static JobTickDecision Decide(
        JobEntry entry,
        string nextRunAt,
        DateTimeOffset now,
        bool running,
        DispatchState dispatch,
        TimeZoneInfo zone
    )
    {
        ArgumentNullException.ThrowIfNull(nextRunAt);
        if (string.CompareOrdinal(nextRunAt, JobSchedule.Iso(now)) > 0)
            return new(JobTickKind.NotDue, null, dispatch);
        if (running)
            return new(JobTickKind.SkippedRunning, JobSchedule.Iso(JobSchedule.NextAfter(entry, now, zone)), dispatch);
        var admitted = DispatchAdmission.TryAdmitDaemonWide(dispatch);
        return admitted.Ok
            ? new(JobTickKind.Run, JobSchedule.Iso(JobSchedule.NextAfter(entry, now, zone)), admitted.State)
            : new(JobTickKind.Denied, null, dispatch, admitted.Reason);
    }
}
