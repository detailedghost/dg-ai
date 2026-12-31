using System.Collections.Immutable;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Jobs;

/// <summary>jobs/runner.ts as a pure reducer: the tick, the daemon-wide admission, the run timeout and the result of each run.</summary>
public static class JobsReducer
{
    public const int FeedItemRetentionRowLimit = 2_000;
    private const string RunKeyPrefix = JobKeys.ChildPrefix + "run:";

    public static bool Handles(IDaemonMessage message) =>
        message
            is Started
                or JobTick
                or JobRowsSynced
                or JobRunRequested
                or JobRunFinished
                or StopAllJobs
                or FeedItemsInserted
                or CountResult { Effect: PruneFeedItems }
                or EffectFailed {
                    Effect: InsertSchedulerNotice or SyncJobRows or InsertFeedItems or StartJobChild { Service: false } or ReadJobSummaries or EnsureJobRow or CheckJobCredentials
                }
                or TimerFired { Key: JobKeys.Tick or JobKeys.StopGrace }
        || message is TimerFired timer && timer.Key.StartsWith(JobKeys.TimeoutPrefix, StringComparison.Ordinal)
        || message is JobChildStarted started && started.Key.StartsWith(RunKeyPrefix, StringComparison.Ordinal)
        || JobRoutes.Handles(message);

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            Started => Arm(state),
            TimerFired { Key: JobKeys.Tick } => Ticked(state),
            JobTick => Tick(state, facts),
            JobRowsSynced synced => Synced(state, synced, facts),
            JobRunRequested requested => Requested(state, requested, facts),
            JobRunFinished finished => Finished(state, finished, facts),
            JobChildStarted started => Unchanged(Pid(state, started)),
            TimerFired { Key: JobKeys.StopGrace } => StageDone(state),
            TimerFired timer => TimedOut(state, timer.Key),
            StopAllJobs => StopAll(state),
            FeedItemsInserted inserted => Inserted(state, inserted, facts),
            CountResult { Effect: PruneFeedItems } pruned => pruned.Count > 0
                ? Log(state, DaemonLogLevel.Info, $"pruned {pruned.Count} feed item(s) past the {FeedItemRetentionRowLimit}-row per-job cap")
                : Unchanged(state),
            EffectFailed { Effect: InsertSchedulerNotice notice } failed => Log(
                state,
                DaemonLogLevel.Warn,
                $"job {notice.Label} collected {notice.Count} item(s) but could not notify {notice.Recipient}: {failed.Reason}"
            ),
            EffectFailed { Effect: StartJobChild start } failed => Finished(
                state,
                new JobRunFinished(start.Label, start.RunId, "", 1, false, false) { FailureReason = failed.Reason },
                facts
            ),
            EffectFailed { Effect: InsertFeedItems insert } failed => new(
                state,
                [
                    new RecordJobRun(insert.JobId, insert.StartedAt, 1, failed.Reason, null),
                    new WriteLog(DaemonLogLevel.Warn, $"job {insert.Label} threw: {failed.Reason}"),
                ]
            ),
            EffectFailed { Effect: SyncJobRows } failed => Log(state, DaemonLogLevel.Warn, $"job tick failed: {failed.Reason}"),
            _ => JobRoutes.Reduce(state, message, facts),
        };

    internal static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Log(DaemonState state, DaemonLogLevel level, string text) => new(state, [new WriteLog(level, text)]);

    private static ReduceResult Arm(DaemonState state) =>
        new(
            state with { Jobs = state.Jobs with { TickArmed = true } },
            [new StartTimer(JobKeys.Tick, TimeSpan.FromMilliseconds(state.Jobs.TickMs)), new Raise(new JobTick())]
        );

    private static ReduceResult Ticked(DaemonState state) =>
        state.Jobs.TickArmed && state.Shutdown.Stage is null
            ? new(state, [new StartTimer(JobKeys.Tick, TimeSpan.FromMilliseconds(state.Jobs.TickMs)), new Raise(new JobTick())])
            : Unchanged(state);

    private static ReduceResult Tick(DaemonState state, MessageFacts facts)
    {
        if (state.Shutdown.Stage is not null || state.Jobs.Stopping)
            return Unchanged(state);
        var jobs = state.Jobs;
        List<IDaemonEffect> effects = [];
        var rows = ImmutableArray.CreateBuilder<JobRowSync>();
        foreach (var parsed in JobTable.Scheduled(facts, jobs.Zone))
        {
            switch (parsed)
            {
                case RejectedJob rejected:
                    jobs = WarnOnce(jobs, effects, $"{rejected.Name}:{StableError(rejected.Error)}", $"job {rejected.Name} is not valid and does not run: {rejected.Error}");
                    break;
                case AParsedJob { Entry: var entry }:
                    rows.Add(SyncOf(entry, facts.Now, jobs.Zone));
                    break;
            }
        }
        if (rows.Count > 0)
            effects.Add(new SyncJobRows(rows.ToImmutable(), facts.Now));
        return new(state with { Jobs = jobs }, effects);
    }

    internal static JobRowSync SyncOf(JobEntry entry, DateTimeOffset now, TimeZoneInfo zone) =>
        new(
            entry.Name,
            entry.Cwd,
            entry.Enabled,
            entry.Schedule is null ? JobSchedule.IntervalOf(entry) : null,
            entry.Schedule,
            JobSchedule.Iso(JobSchedule.FirstRun(entry, now, zone)),
            JobSchedule.Iso(JobSchedule.NextAfter(entry, now, zone))
        )
        {
            Entry = entry,
        };

    private static string StableError(string error)
    {
        var at = error.LastIndexOf(" has no run after ", StringComparison.Ordinal);
        return at < 0 ? error : error[..at];
    }

    private static JobsState WarnOnce(JobsState jobs, List<IDaemonEffect> effects, string key, string text)
    {
        if (jobs.Warned.Contains(key))
            return jobs;
        effects.Add(new WriteLog(DaemonLogLevel.Warn, text));
        return jobs with { Warned = jobs.Warned.Add(key) };
    }

    private static ReduceResult Synced(DaemonState state, JobRowsSynced synced, MessageFacts facts)
    {
        var current = state;
        List<IDaemonEffect> effects = [];
        for (var i = 0; i < synced.Rows.Length && i < synced.Effect.Rows.Length; i++)
        {
            var row = synced.Rows[i];
            var entry = synced.Effect.Rows[i].Entry;
            if (!row.Moved || row.JobId is not { } jobId || row.NextRunAt is not { } nextRunAt)
            {
                if (entry.Enabled)
                    current = current with { Jobs = WarnOnce(current.Jobs, effects, $"{entry.Name}:unmoved", $"job {entry.Name} does not run: a scheduled row with this name did not move") };
                continue;
            }
            if (!entry.Enabled)
                continue;
            var decision = JobTickPlan.Decide(entry, nextRunAt, facts.Now, current.Jobs.IsRunning(entry.Name), current.Dispatch, current.Jobs.Zone);
            switch (decision.Kind)
            {
                case JobTickKind.SkippedRunning:
                    effects.Add(new SetJobNextRun(jobId, decision.NextRunAt!));
                    effects.Add(new WriteLog(DaemonLogLevel.Info, $"job {entry.Name}: skipped a run, the run before it is not complete"));
                    break;
                case JobTickKind.Denied:
                    effects.Add(new WriteLog(DaemonLogLevel.Warn, $"job {entry.Name} skipped: {decision.Reason}"));
                    break;
                case JobTickKind.Run:
                    current = Launch(current with { Dispatch = decision.Dispatch }, entry, jobId, facts, effects);
                    effects.Add(new SetJobNextRun(jobId, decision.NextRunAt!));
                    break;
            }
        }
        return new(current, effects);
    }

    private static ReduceResult Requested(DaemonState state, JobRunRequested requested, MessageFacts facts)
    {
        if (state.Jobs.IsRunning(requested.Label) || JobTable.Find(JobTable.Scheduled(facts, state.Jobs.Zone), requested.Label) is not ScheduledJob { Entry: var entry })
            return Unchanged(state);
        var admitted = DispatchAdmission.TryAdmitDaemonWide(state.Dispatch);
        if (!admitted.Ok)
            return Log(state, DaemonLogLevel.Warn, $"job {requested.Label} skipped: {admitted.Reason}");
        List<IDaemonEffect> effects = [];
        var launched = Launch(state with { Dispatch = admitted.State }, entry, requested.JobId, facts, effects);
        return new(launched, effects);
    }

    /// <summary>Starts one admitted run: the child effect and, for a feed or a timeout, the run timer.</summary>
    internal static DaemonState Launch(DaemonState state, JobEntry entry, string jobId, MessageFacts facts, List<IDaemonEffect> effects)
    {
        var runId = state.Jobs.NextRunId + 1;
        var run = new JobRun(entry.Name, jobId, runId, JobKeys.Run(entry.Name, runId), facts.Now)
        {
            Feed = entry.Feed,
            Notify = entry.Notify,
            TimeoutMs = entry.TimeoutMs ?? (entry.Feed ? DispatchLimits.MaxTimeoutMs : null),
        };
        effects.Add(new StartJobChild(run.Key, entry.Name, runId));
        if (run.TimeoutMs is { } timeout)
            effects.Add(new StartTimer(run.TimeoutKey, TimeSpan.FromMilliseconds(Math.Max(1, timeout))));
        return state with { Jobs = state.Jobs with { NextRunId = runId, Runs = state.Jobs.Runs.SetItem(entry.Name, run) } };
    }

    private static DaemonState Pid(DaemonState state, JobChildStarted started) =>
        state.Jobs.FindByKey(started.Key) is { } run
            ? state with { Jobs = state.Jobs with { Runs = state.Jobs.Runs.SetItem(run.Label, run with { Pid = started.Pid }) } }
            : state;

    private static ReduceResult TimedOut(DaemonState state, string key)
    {
        foreach (var run in state.Jobs.Runs.Values)
        {
            if (run.TimeoutKey == key)
                return new(state, [new KillChild(run.Key, DispatchLimits.KillGraceMs)]);
        }
        return Unchanged(state);
    }

    private static ReduceResult Finished(DaemonState state, JobRunFinished finished, MessageFacts facts)
    {
        if (!state.Jobs.Runs.TryGetValue(finished.Label, out var run) || run.RunId != finished.RunId)
            return Unchanged(state);
        var released = state with
        {
            Dispatch = DispatchAdmission.ReleaseDaemonWide(state.Dispatch),
            Jobs = state.Jobs with { Runs = state.Jobs.Runs.Remove(run.Label) },
        };
        List<IDaemonEffect> effects = [new CancelTimer(run.TimeoutKey)];
        var error = FailureOf(run, finished);
        if (error is not null)
        {
            effects.Add(new RecordJobRun(run.JobId, run.StartedAt, 1, error, null));
            effects.Add(new WriteLog(DaemonLogLevel.Warn, $"job {run.Label} failed: {error}"));
        }
        else if (!run.Feed)
            effects.Add(new RecordJobRun(run.JobId, run.StartedAt, 0, null, null));
        else
        {
            var parsed = FeedParse.ParseFeedLines(finished.Stdout);
            if (!parsed.IsOk)
            {
                effects.Add(new RecordJobRun(run.JobId, run.StartedAt, 1, parsed.Error, null));
                effects.Add(new WriteLog(DaemonLogLevel.Warn, $"job {run.Label} failed: {parsed.Error}"));
            }
            else
            {
                effects.Add(new InsertFeedItems(run.JobId, parsed.Value, facts.Now) { Label = run.Label, Notify = run.Notify, StartedAt = run.StartedAt });
            }
        }
        foreach (var requestId in run.StopRequests)
            effects.Add(new Raise(new JobStatusWanted(requestId, run.Label)));
        if (released.Shutdown.Stage == ShutdownStage.StopJobs && released.Jobs.Runs.IsEmpty)
        {
            effects.Add(new CancelTimer(JobKeys.StopGrace));
            effects.Add(new Raise(new ShutdownStageDone(ShutdownStage.StopJobs)));
        }
        return new(released, effects);
    }

    private static string? FailureOf(JobRun run, JobRunFinished finished) =>
        finished.FailureReason is { } reason ? reason
        : run.Stopped ? "stopped by the owner"
        : finished.TimedOut ? $"timed out after {JobSchedule.FormatDurationMs(run.TimeoutMs ?? DispatchLimits.MaxTimeoutMs)}"
        : finished.ReadError is { } read ? $"could not read the output: {read}"
        : finished.OutputTruncated ? $"output passed {DispatchLimits.MaxOutputBytes} bytes; command killed"
        : finished.ExitCode != 0 ? $"command exited with status {finished.ExitCode}"
        : null;

    private static ReduceResult Inserted(DaemonState state, FeedItemsInserted inserted, MessageFacts facts)
    {
        List<IDaemonEffect> effects = [new RecordJobRun(inserted.Effect.JobId, inserted.Effect.StartedAt, 0, null, null)];
        var label = inserted.Effect.Label;
        if (inserted.Effect.Notify is { } notify && inserted.Inserted.Length > 0)
        {
            var titles = new string[inserted.Inserted.Length];
            for (var i = 0; i < titles.Length; i++)
                titles[i] = inserted.Inserted[i].Title;
            effects.Add(new InsertSchedulerNotice(label, notify, JobNotify.Body(label, titles), facts.Now) { Count = titles.Length });
        }
        if (inserted.Inserted.Length > 0)
            effects.Add(new WriteLog(DaemonLogLevel.Info, $"job {label} added {inserted.Inserted.Length} item(s)"));
        return new(state, effects);
    }

    private static ReduceResult StopAll(DaemonState state)
    {
        List<IDaemonEffect> effects = [];
        var jobs = state.Jobs with { Stopping = true };
        if (jobs.TickArmed)
        {
            effects.Add(new CancelTimer(JobKeys.Tick));
            jobs = jobs with { TickArmed = false };
        }
        foreach (var run in jobs.Runs.Values)
        {
            jobs = jobs with { Runs = jobs.Runs.SetItem(run.Label, run with { Stopped = true }) };
            effects.Add(new KillChild(run.Key, DispatchLimits.KillGraceMs));
        }
        if (jobs.Runs.IsEmpty)
            effects.Add(new Raise(new ShutdownStageDone(ShutdownStage.StopJobs)));
        else
            effects.Add(new StartTimer(JobKeys.StopGrace, TimeSpan.FromMilliseconds(DispatchLimits.KillGraceMs + StopGraceSlackMs)));
        return new(state with { Jobs = jobs }, effects);
    }

    /// <summary>Time past the kill grace before the stage gives up on an exit message.</summary>
    public const int StopGraceSlackMs = 5_000;

    private static ReduceResult StageDone(DaemonState state) =>
        state.Shutdown.Stage == ShutdownStage.StopJobs
            ? new(state, [new WriteLog(DaemonLogLevel.Warn, $"{state.Jobs.Runs.Count} job run(s) did not exit after the stop grace"), new Raise(new ShutdownStageDone(ShutdownStage.StopJobs))])
            : Unchanged(state);
}
