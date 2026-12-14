using System.Collections.Immutable;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Http;

namespace Dg.Daemon.Dispatch;

public readonly record struct RateKey(string SessionId, string Label);

public enum KillReason
{
    None,
    Timeout,
    OutputCap,
}

/// <summary>The invocation whose manifest read, launch check or row insert runs in this turn.</summary>
public sealed record PendingInvocation(long SocketId, string SessionId, string Label, JsValue Params, string Id, DateTimeOffset Now)
{
    public IReadOnlyList<string>? Argv { get; init; }

    public string? ArgvError { get; init; }

    public string Cwd { get; init; } = "";

    public ResolvedLimits? Limits { get; init; }

    public IReadOnlyDictionary<string, string>? Env { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SocketId = ").Append(SocketId).Append(", SessionId = ").Append(SessionId).Append(", Label = ").Append(Label).Append(", Id = ").Append(Id);
        return true;
    }
}

/// <summary>A dispatched child: the row it writes, the output it has sent and why it was killed.</summary>
public sealed record RunningInvocation(string Key, long SocketId, string SessionId, string Id, long Seq, string Program, ResolvedLimits Limits)
{
    public string Stdout { get; init; } = "";

    public string Stderr { get; init; } = "";

    public double TotalBytes { get; init; }

    public bool Capped { get; init; }

    public KillReason KilledFor { get; init; }

    public bool Writing { get; init; }

    public bool Waited { get; init; }

    public string? FailureReason { get; init; }

    public bool ExitOk { get; init; }

    public string TimeoutKey => DispatchReducer.TimeoutPrefix + Key;

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Key = ").Append(Key).Append(", SessionId = ").Append(SessionId).Append(", Id = ").Append(Id).Append(", Seq = ").Append(Seq);
        return true;
    }
}

/// <summary>DispatchScheduler of Bun in memory: in-flight counts, the per-label time stamps and the running children.</summary>
public sealed record DispatchState(int DaemonInFlight)
{
    public static DispatchState Empty { get; } = new(0);

    public ImmutableDictionary<string, int> SessionInFlight { get; init; } = ImmutableDictionary<string, int>.Empty.WithComparers(StringComparer.Ordinal);

    public ImmutableDictionary<RateKey, ImmutableList<long>> Stamps { get; init; } = ImmutableDictionary<RateKey, ImmutableList<long>>.Empty;

    public long LastSweep { get; init; }

    public PendingInvocation? Pending { get; init; }

    public ImmutableDictionary<string, RunningInvocation> Running { get; init; } = ImmutableDictionary<string, RunningInvocation>.Empty.WithComparers(StringComparer.Ordinal);

    public long NextKey { get; init; }
}

public readonly record struct DispatchAdmitted(bool Ok, DispatchState State, string? Reason);

public static class DispatchAdmission
{
    public static DispatchAdmitted TryAdmitDaemonWide(DispatchState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        return state.DaemonInFlight >= DispatchLimits.MaxConcurrentDaemonWide
            ? new(false, state, CapacityReason)
            : new(true, state with { DaemonInFlight = state.DaemonInFlight + 1 }, null);
    }

    public static DispatchState ReleaseDaemonWide(DispatchState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        return state.DaemonInFlight > 0 ? state with { DaemonInFlight = state.DaemonInFlight - 1 } : state;
    }

    /// <summary>tryAdmit: the per-minute rate of the label, then the session limit, then the daemon-wide cap.</summary>
    public static DispatchAdmitted TryAdmit(DispatchState state, string sessionId, string label, ResolvedLimits limits, long nowMs)
    {
        ArgumentNullException.ThrowIfNull(state);
        ArgumentNullException.ThrowIfNull(limits);
        var key = new RateKey(sessionId, label);
        var stamps = state.Stamps;
        var lastSweep = state.LastSweep;
        if (nowMs - lastSweep >= DispatchLimits.RateWindowMs)
        {
            lastSweep = nowMs;
            foreach (var (seen, times) in state.Stamps)
            {
                if (AllAtOrBefore(times, nowMs - DispatchLimits.RateWindowMs))
                    stamps = stamps.Remove(seen);
            }
        }
        var recent = ImmutableList.CreateBuilder<long>();
        if (stamps.TryGetValue(key, out var held))
        {
            foreach (var time in held)
            {
                if (time > nowMs - DispatchLimits.RateWindowMs)
                    recent.Add(time);
            }
        }
        var swept = state with { Stamps = stamps, LastSweep = lastSweep };
        if (recent.Count >= limits.MaxInvocationsPerMinute)
        {
            return new(
                false,
                swept with { Stamps = stamps.SetItem(key, recent.ToImmutable()) },
                $"rate limit exceeded: more than {JsNumberText.Of(limits.MaxInvocationsPerMinute)} invocations per minute for \"{label}\""
            );
        }
        var sessionCount = state.SessionInFlight.TryGetValue(sessionId, out var count) ? count : 0;
        if (sessionCount >= limits.MaxConcurrentPerSession)
            return new(false, swept, $"too many concurrent invocations for this session (max {JsNumberText.Of(limits.MaxConcurrentPerSession)})");
        if (state.DaemonInFlight >= DispatchLimits.MaxConcurrentDaemonWide)
            return new(false, swept, CapacityReason);
        recent.Add(nowMs);
        return new(
            true,
            swept with
            {
                Stamps = stamps.SetItem(key, recent.ToImmutable()),
                SessionInFlight = state.SessionInFlight.SetItem(sessionId, sessionCount + 1),
                DaemonInFlight = state.DaemonInFlight + 1,
            },
            null
        );
    }

    public static DispatchState Release(DispatchState state, string sessionId)
    {
        ArgumentNullException.ThrowIfNull(state);
        var count = state.SessionInFlight.TryGetValue(sessionId, out var held) ? held : 0;
        return state with
        {
            SessionInFlight = count <= 1 ? state.SessionInFlight.Remove(sessionId) : state.SessionInFlight.SetItem(sessionId, count - 1),
            DaemonInFlight = Math.Max(0, state.DaemonInFlight - 1),
        };
    }

    private static string CapacityReason => $"daemon is at capacity (max {DispatchLimits.MaxConcurrentDaemonWide} concurrent invocations)";

    private static bool AllAtOrBefore(ImmutableList<long> times, long cutoff)
    {
        foreach (var time in times)
        {
            if (time > cutoff)
                return false;
        }
        return true;
    }
}
