using Dg.Daemon.Http;
using Dg.Daemon.Jobs;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;

namespace Dg.Daemon.Services;

/// <summary>services/supervisor.ts as a pure reducer: start, backoff restarts, stop and the stop services stage.</summary>
public static class ServicesReducer
{
    public const string BackoffPrefix = "service-backoff:";
    public const string StopGraceKey = "service-stop-grace";
    private const string KeyPrefix = JobKeys.ChildPrefix + "service:";
    private const long StopGraceSlackMs = 5_000;

    public static bool Handles(IDaemonMessage message) =>
        message
            is Started
                or ServiceStartRequested
                or ServiceStopRequested
                or ServicesAutostartRequested
                or StopAllServices
                or ServiceStartFailed
                or EffectFailed { Effect: StartJobChild { Service: true } }
                or TimerFired { Key: StopGraceKey }
        || message is TimerFired timer && timer.Key.StartsWith(BackoffPrefix, StringComparison.Ordinal)
        || message is ChildExited exited && exited.Key.StartsWith(KeyPrefix, StringComparison.Ordinal)
        || message is JobChildStarted started && started.Key.StartsWith(KeyPrefix, StringComparison.Ordinal);

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        RearmIdle(state, ReduceArea(state, message, facts));

    private static ReduceResult RearmIdle(DaemonState before, ReduceResult after) =>
        before.Services.RunningCount > 0 && after.State.Services.RunningCount == 0 && after.State.Shutdown.Stage is null
            ? after with { Effects = [.. after.Effects, new Raise(new ActivityNoted())] }
            : after;

    private static ReduceResult ReduceArea(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            Started => new(state, [new Raise(new ServicesAutostartRequested())]),
            ServicesAutostartRequested => Autostart(state, facts),
            ServiceStartRequested start => Start(state, start.Label, start.RequestId, autostart: false, facts),
            ServiceStopRequested stop => Stop(state, stop.Label, stop.RequestId, facts),
            ServiceStartFailed failed => StartFailed(state, failed, facts),
            EffectFailed { Effect: StartJobChild start } failed => StartFailed(state, new ServiceStartFailed(start.Label, start.RunId, failed.Reason) { AfterPreflight = true }, facts),
            JobChildStarted started => Launched(state, started),
            ChildExited exited => Exited(state, exited, facts),
            TimerFired { Key: StopGraceKey } => GraceOver(state),
            TimerFired timer => Restart(state, timer.Key, facts),
            StopAllServices => StopAll(state),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Autostart(DaemonState state, MessageFacts facts)
    {
        if (state.Shutdown.Stage is not null)
            return Unchanged(state);
        var current = state;
        List<IDaemonEffect> effects = [];
        foreach (var parsed in JobTable.Continuous(facts, state.Jobs.Zone))
        {
            if (parsed is not ContinuousJob { Entry.Enabled: true })
                continue;
            var result = Start(current, parsed.Name, null, autostart: true, facts);
            current = result.State;
            effects.AddRange(result.Effects);
        }
        return new(current, effects);
    }

    private static ReduceResult Start(DaemonState state, string label, long? requestId, bool autostart, MessageFacts facts)
    {
        var parsed = JobTable.Find(JobTable.Continuous(facts, state.Jobs.Zone), label);
        if (parsed is not ContinuousJob { Entry: var entry })
        {
            var refusal = parsed is RejectedJob rejected
                ? ServiceFail(ServiceFailKind.Invalid, rejected.Error)
                : HttpAnswers.Refuse(404, $"no job named \"{label}\"");
            return Answer(state, requestId, refusal, autostart ? $"service {label} not autostarted: {(parsed as RejectedJob)?.Error ?? "unknown"}" : null);
        }
        if (state.Services.Get(label) is { State: not ServiceRunState.Stopped } current)
        {
            var text = $"\"{label}\" is already {Wire(current.State)}";
            return Answer(state, requestId, ServiceFail(ServiceFailKind.Conflict, text), autostart ? $"service {label} not autostarted: {text}" : null);
        }
        var runId = state.Services.NextRunId + 1;
        var started = new ServiceEntry(label, ServiceRunState.Running, runId)
        {
            Key = JobKeys.Service(label, runId),
            StartedAt = facts.Now,
            StopTimeoutMs = entry.StopTimeoutMs,
            Autostart = autostart,
            StartRequest = requestId,
        };
        return new(
            state with { Services = state.Services.With(started) with { NextRunId = runId } },
            [new StartJobChild(started.Key, label, runId) { Service = true, Preflight = true }]
        );
    }

    private static ReduceResult Answer(DaemonState state, long? requestId, Host.DaemonResponse refusal, string? warning)
    {
        if (requestId is { } id)
            return new(state, [new Respond(id, refusal)]);
        return warning is null ? Unchanged(state) : new(state, [new WriteLog(DaemonLogLevel.Warn, warning)]);
    }

    internal static Host.DaemonResponse ServiceFail(ServiceFailKind kind, string text) =>
        HttpAnswers.Refuse(kind == ServiceFailKind.Conflict ? 409 : 400, text);

    internal static string Wire(ServiceRunState state) =>
        state switch
        {
            ServiceRunState.Running => "running",
            ServiceRunState.Backoff => "backoff",
            _ => "stopped",
        };

    private static ReduceResult StartFailed(DaemonState state, ServiceStartFailed failed, MessageFacts facts)
    {
        if (state.Services.Get(failed.Label) is not { State: ServiceRunState.Running } entry || entry.RunId != failed.RunId)
            return Unchanged(state);
        if (entry.Stopping || state.Shutdown.Stage is not null)
            return Stopped(state, entry with { LastExit = $"failed to start: {failed.Reason}" });
        if (entry.Launched || failed.AfterPreflight)
            return Failed(state, entry with { LastExit = $"failed to start: {failed.Reason}" }, facts);
        var stopped = entry with { State = ServiceRunState.Stopped, Key = null, StartRequest = null, LastExit = $"failed to start: {failed.Reason}" };
        var next = state with { Services = state.Services.With(stopped) };
        List<IDaemonEffect> effects = [];
        if (entry.StartRequest is { } requestId)
            effects.Add(new Respond(requestId, ServiceFail(failed.Kind, failed.Reason)));
        else if (entry.Autostart)
            effects.Add(new WriteLog(DaemonLogLevel.Warn, $"service {failed.Label} not autostarted: {failed.Reason}"));
        return new(next, effects);
    }

    private static ReduceResult Launched(DaemonState state, JobChildStarted started)
    {
        if (state.Services.FindByKey(started.Key) is not { State: ServiceRunState.Running } entry)
            return Unchanged(state);
        var running = entry with { Pid = started.Pid, Launched = true, StartRequest = null };
        var next = state with { Services = state.Services.With(running) };
        List<IDaemonEffect> effects = [new WriteLog(DaemonLogLevel.Info, $"service {entry.Label} started (pid {started.Pid})")];
        if (entry.StartRequest is { } requestId)
            effects.Add(new Respond(requestId, JobStatusJson.Answer(JobStatusJson.Service(next, entry.Label))));
        return new(next, effects);
    }

    private static ReduceResult Exited(DaemonState state, ChildExited exited, MessageFacts facts)
    {
        if (state.Services.FindByKey(exited.Key) is not { State: ServiceRunState.Running } entry)
            return Unchanged(state);
        var ended = entry with { LastExit = DescribeExit(exited.ExitCode), Pid = null };
        if (entry.Stopping || state.Shutdown.Stage is not null || exited.ExitCode == 0)
            return Stopped(state, ended);
        return Failed(state, ended, facts);
    }

    private static ReduceResult Failed(DaemonState state, ServiceEntry entry, MessageFacts facts)
    {
        var ranMs = entry.StartedAt is { } at ? facts.NowMs - at.ToUnixTimeMilliseconds() : 0;
        var failures = Supervisor.NextFailureCount(entry.Failures, ranMs);
        var delay = Supervisor.ExponentialBackoffMs(failures);
        var waiting = entry with { State = ServiceRunState.Backoff, Key = null, Failures = failures, StartRequest = null };
        var next = state with { Services = state.Services.With(waiting) };
        List<IDaemonEffect> effects =
        [
            new WriteLog(DaemonLogLevel.Warn, $"service {entry.Label}: {entry.LastExit}; restarting in {delay}ms"),
            new StartTimer(waiting.BackoffKey, TimeSpan.FromMilliseconds(delay)),
        ];
        if (entry.StartRequest is { } requestId)
            effects.Add(new Respond(requestId, JobStatusJson.Answer(JobStatusJson.Service(next, entry.Label))));
        return new(next, effects);
    }

    private static ReduceResult Stopped(DaemonState state, ServiceEntry entry)
    {
        var stopped = entry with { State = ServiceRunState.Stopped, Key = null, Stopping = false, StopRequests = [], StartRequest = null };
        var next = state with { Services = state.Services.With(stopped) };
        List<IDaemonEffect> effects = [new WriteLog(DaemonLogLevel.Info, $"service {entry.Label} stopped ({entry.LastExit ?? "stopped"})")];
        foreach (var requestId in entry.StopRequests)
            effects.Add(new Respond(requestId, JobStatusJson.Answer(JobStatusJson.Service(next, entry.Label))));
        if (next.Shutdown.Stage == ShutdownStage.StopServices && next.Services.RunningCount == 0)
        {
            effects.Add(new CancelTimer(StopGraceKey));
            effects.Add(new Raise(new ShutdownStageDone(ShutdownStage.StopServices)));
        }
        return new(next, effects);
    }

    private static ReduceResult Restart(DaemonState state, string key, MessageFacts facts)
    {
        ServiceEntry? waiting = null;
        foreach (var entry in state.Services.Entries.Values)
        {
            if (entry.State == ServiceRunState.Backoff && entry.BackoffKey == key)
                waiting = entry;
        }
        if (waiting is null || state.Shutdown.Stage is not null)
            return Unchanged(state);
        var runId = state.Services.NextRunId + 1;
        var running = waiting with
        {
            State = ServiceRunState.Running,
            RunId = runId,
            Key = JobKeys.Service(waiting.Label, runId),
            Restarts = waiting.Restarts + 1,
            StartedAt = facts.Now,
        };
        return new(
            state with { Services = state.Services.With(running) with { NextRunId = runId } },
            [new StartJobChild(running.Key!, running.Label, runId) { Service = true }]
        );
    }

    private static ReduceResult Stop(DaemonState state, string label, long? requestId, MessageFacts facts)
    {
        var entry = state.Services.Get(label);
        if (entry is null or { State: ServiceRunState.Stopped })
        {
            if (requestId is not { } id)
                return Unchanged(state);
            return JobTable.Find(JobTable.Continuous(facts, state.Jobs.Zone), label) is null && entry is null
                ? new(state, [new Respond(id, HttpAnswers.Refuse(404, $"no job named \"{label}\""))])
                : new(state, [new Respond(id, JobStatusJson.Answer(JobStatusJson.Service(state, label, facts)))]);
        }
        if (entry.State == ServiceRunState.Backoff)
        {
            var result = Stopped(state, entry with { StopRequests = requestId is { } id ? entry.StopRequests.Add(id) : entry.StopRequests });
            return result with { Effects = [new CancelTimer(entry.BackoffKey), .. result.Effects] };
        }
        var stopping = entry with { Stopping = true, StopRequests = requestId is { } waitId ? entry.StopRequests.Add(waitId) : entry.StopRequests };
        IReadOnlyList<IDaemonEffect> effects = entry.Stopping ? [] : [new KillChild(entry.Key!, (int)Math.Min(entry.StopTimeoutMs, int.MaxValue))];
        return new(state with { Services = state.Services.With(stopping) }, effects);
    }

    private static ReduceResult StopAll(DaemonState state)
    {
        var current = state;
        List<IDaemonEffect> effects = [];
        long longest = 0;
        foreach (var entry in state.Services.Entries.Values)
        {
            if (entry.State == ServiceRunState.Stopped)
                continue;
            if (entry.State == ServiceRunState.Backoff)
            {
                effects.Add(new CancelTimer(entry.BackoffKey));
                current = current with { Services = current.Services.With(entry with { State = ServiceRunState.Stopped, Key = null }) };
                effects.Add(new WriteLog(DaemonLogLevel.Info, $"service {entry.Label} stopped ({entry.LastExit ?? "stopped"})"));
                continue;
            }
            longest = Math.Max(longest, entry.StopTimeoutMs);
            current = current with { Services = current.Services.With(entry with { Stopping = true }) };
            if (!entry.Stopping)
                effects.Add(new KillChild(entry.Key!, (int)Math.Min(entry.StopTimeoutMs, int.MaxValue)));
        }
        if (current.Services.RunningCount == 0)
            effects.Add(new Raise(new ShutdownStageDone(ShutdownStage.StopServices)));
        else
            effects.Add(new StartTimer(StopGraceKey, TimeSpan.FromMilliseconds(longest + StopGraceSlackMs)));
        return new(current, effects);
    }

    private static ReduceResult GraceOver(DaemonState state) =>
        state.Shutdown.Stage == ShutdownStage.StopServices
            ? new(
                state,
                [
                    new WriteLog(DaemonLogLevel.Warn, $"{state.Services.RunningCount} service(s) did not exit after the stop grace"),
                    new Raise(new ShutdownStageDone(ShutdownStage.StopServices)),
                ]
            )
            : Unchanged(state);

    private static string DescribeExit(int code) =>
        code switch
        {
            129 => "killed by SIGHUP",
            130 => "killed by SIGINT",
            137 => "killed by SIGKILL",
            143 => "killed by SIGTERM",
            _ => $"exit {code}",
        };
}
