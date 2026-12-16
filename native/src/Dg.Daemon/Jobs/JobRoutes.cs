using Dg.Daemon.Credentials;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Services;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Jobs;

/// <summary>Raised to answer a request with the status row of one job once its run has settled.</summary>
public sealed record JobStatusWanted(long RequestId, string Label) : IDaemonMessage;

/// <summary>handleJobRoute of http.ts and the job control of jobs/control.ts.</summary>
internal static class JobRoutes
{
    public const string JobsPath = "/jobs";

    public static bool Handles(IDaemonMessage message) =>
        message
            is JobStatusWanted
                or JobRowEnsured
                or JobSummariesRead
                or JobCredentialsChecked
                or EffectFailed { Effect: ReadJobSummaries or EnsureJobRow or CheckJobCredentials };

    public static ReduceResult Head(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        if (JobCredentialsRoute.Matches(head.Path, out var segment))
            return JobCredentialsRoute.Head(state, requestId, head, segment, facts);
        if (Guards.RefuseForeignOrigin(head, facts, Guards.HasOwnerCredential(head, facts)) is { } refusal)
            return Answer(state, requestId, refusal);
        var segments = new List<string>();
        foreach (var raw in head.Path[JobsPath.Length..].Split('/'))
        {
            if (raw.Length == 0)
                continue;
            if (JsUri.DecodeComponent(raw) is not { } decoded)
                return Answer(state, requestId, HttpAnswers.Refuse(400, "malformed service path"));
            segments.Add(decoded);
        }
        if (segments.Count == 0 && head.Method == "GET")
            return new(state, [new ReadJobSummaries { RequestId = requestId }]);
        if (segments.Count != 2 || head.Method != "POST" || segments[1] is not ("start" or "stop"))
            return Answer(state, requestId, HttpAnswers.NotFound);
        var label = segments[0];
        var start = segments[1] == "start";
        if (!IsScheduled(state, label, facts))
            return start
                ? new(state, [new Raise(new ServiceStartRequested(label) { RequestId = requestId })])
                : new(state, [new Raise(new ServiceStopRequested(label) { RequestId = requestId })]);
        return start ? RunNow(state, requestId, label, facts) : StopRun(state, requestId, label);
    }

    private static ReduceResult Answer(DaemonState state, long requestId, DaemonResponse response) => new(state, [new Respond(requestId, response)]);

    private static bool IsScheduled(DaemonState state, string label, MessageFacts facts) =>
        JobTable.Find(JobTable.Scheduled(facts, state.Jobs.Zone), label) is not null
        && state.Services.Get(label) is not { State: ServiceRunState.Running or ServiceRunState.Backoff };

    private static ReduceResult RunNow(DaemonState state, long requestId, string label, MessageFacts facts)
    {
        var parsed = JobTable.Find(JobTable.Scheduled(facts, state.Jobs.Zone), label);
        if (parsed is RejectedJob rejected)
            return Answer(state, requestId, HttpAnswers.Refuse(400, rejected.Error));
        if (state.Jobs.IsRunning(label))
            return Answer(state, requestId, HttpAnswers.Refuse(409, $"job \"{label}\" already runs"));
        return new(state, [new CheckJobCredentials(requestId, ((AParsedJob)parsed!).Entry)]);
    }

    private static ReduceResult StopRun(DaemonState state, long requestId, string label)
    {
        if (!state.Jobs.Runs.TryGetValue(label, out var run))
            return new(state, [new Raise(new JobStatusWanted(requestId, label))]);
        var stopped = run with { Stopped = true, StopRequests = run.StopRequests.Add(requestId) };
        IReadOnlyList<IDaemonEffect> effects = run.Stopped ? [] : [new Runtime.KillChild(run.Key, Dispatch.DispatchLimits.KillGraceMs)];
        return new(state with { Jobs = state.Jobs with { Runs = state.Jobs.Runs.SetItem(label, stopped) } }, effects);
    }

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            JobStatusWanted wanted => new(state, [new ReadJobSummaries { RequestId = wanted.RequestId, Only = wanted.Label }]),
            JobRowEnsured ensured => Ensured(state, ensured, facts),
            JobCredentialsChecked { Error: { } error } checkedJob => Answer(state, checkedJob.RequestId, HttpAnswers.Refuse(400, error)),
            JobCredentialsChecked checkedJob when state.Jobs.IsRunning(checkedJob.Job.Name) => Answer(
                state,
                checkedJob.RequestId,
                HttpAnswers.Refuse(409, $"job \"{checkedJob.Job.Name}\" already runs")
            ),
            JobCredentialsChecked checkedJob => new(
                state,
                [new EnsureJobRow(JobsReducer.SyncOf(checkedJob.Job, facts.Now, state.Jobs.Zone), facts.Now) { RequestId = checkedJob.RequestId }]
            ),
            JobSummariesRead read => Summaries(state, read, facts),
            EffectFailed { Effect: ReadJobSummaries read } failed => Unanswerable(state, read.RequestId, failed.Reason),
            EffectFailed { Effect: EnsureJobRow ensure } failed => Unanswerable(state, ensure.RequestId, failed.Reason),
            EffectFailed { Effect: CheckJobCredentials check } failed => Unanswerable(state, check.RequestId, failed.Reason),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Unanswerable(DaemonState state, long requestId, string reason) =>
        new(
            state,
            [
                new WriteLog(DaemonLogLevel.Error, $"unhandled request error: {reason.ReplaceLineEndings(" ")}"),
                new Respond(requestId, DaemonResponse.InternalError),
            ]
        );

    private static ReduceResult Ensured(DaemonState state, JobRowEnsured ensured, MessageFacts facts)
    {
        var requestId = ensured.Effect.RequestId;
        var entry = ensured.Effect.Row.Entry;
        if (!ensured.Row.Moved || ensured.Row.JobId is not { } jobId)
            return Answer(state, requestId, HttpAnswers.Refuse(400, $"job \"{entry.Name}\" has a row that did not move"));
        if (state.Jobs.IsRunning(entry.Name))
            return Answer(state, requestId, HttpAnswers.Refuse(409, $"job \"{entry.Name}\" already runs"));
        var admitted = Dispatch.DispatchAdmission.TryAdmitDaemonWide(state.Dispatch);
        if (!admitted.Ok)
            return Answer(state, requestId, HttpAnswers.Refuse(409, "daemon is at capacity"));
        List<IDaemonEffect> effects = [];
        var launched = JobsReducer.Launch(state with { Dispatch = admitted.State }, entry, jobId, facts, effects);
        if (ensured.Fresh)
            effects.Add(new SetJobNextRun(jobId, ensured.Effect.Row.NextAfter));
        effects.Add(new Raise(new JobStatusWanted(requestId, entry.Name)));
        return new(launched, effects);
    }

    private static ReduceResult Summaries(DaemonState state, JobSummariesRead read, MessageFacts facts)
    {
        var requestId = read.Effect.RequestId;
        var scheduled = JobTable.Scheduled(facts, state.Jobs.Zone);
        if (read.Effect.Only is { } only)
        {
            var parsed = JobTable.Find(scheduled, only);
            return parsed is null
                ? Answer(state, requestId, HttpAnswers.Refuse(404, $"no job named \"{only}\""))
                : Answer(state, requestId, JobStatusJson.Answer(JobStatusJson.Scheduled(state, parsed, RowOf(read, only), facts.Now)));
        }
        var rows = new List<JobStatusRow>();
        var held = new HashSet<string>(StringComparer.Ordinal);
        var labels = new List<string>();
        foreach (var parsed in JobTable.Continuous(facts, state.Jobs.Zone))
            labels.Add(parsed.Name);
        foreach (var entry in state.Services.Entries.Values)
        {
            if (entry.State != ServiceRunState.Stopped && !labels.Contains(entry.Label))
                labels.Add(entry.Label);
        }
        foreach (var label in labels)
        {
            var row = JobStatusJson.Service(state, label, facts);
            rows.Add(row);
            if (row.State is "running" or "backoff")
                held.Add(label);
        }
        foreach (var parsed in scheduled)
        {
            if (!held.Contains(parsed.Name))
                rows.Add(JobStatusJson.Scheduled(state, parsed, RowOf(read, parsed.Name), facts.Now));
        }
        return Answer(state, requestId, JobStatusJson.List(state.Identity.InstanceId, rows));
    }

    private static JobSummaryRow? RowOf(JobSummariesRead read, string label)
    {
        foreach (var row in read.Rows)
        {
            if (row.Label == label)
                return row;
        }
        return null;
    }
}
