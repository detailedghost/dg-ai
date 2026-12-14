using System.Collections.Immutable;

namespace Dg.Daemon.Jobs;

/// <summary>One scheduled run that holds a daemon-wide slot.</summary>
public sealed record JobRun(string Label, string JobId, long RunId, string Key, DateTimeOffset StartedAt)
{
    public bool Feed { get; init; }

    public string? Notify { get; init; }

    public double? TimeoutMs { get; init; }

    public bool Stopped { get; init; }

    public int? Pid { get; init; }

    public ImmutableList<long> StopRequests { get; init; } = [];

    public string TimeoutKey => JobKeys.Timeout(Label, RunId);
}

/// <summary>What Bun keeps in memory for scheduled jobs: the runs in progress, the tick timer, the warned set and the refresh limiter.</summary>
public sealed record JobsState
{
    public static JobsState Empty { get; } = new();

    public ImmutableDictionary<string, JobRun> Runs { get; init; } = ImmutableDictionary<string, JobRun>.Empty.WithComparers(StringComparer.Ordinal);

    public long NextRunId { get; init; }

    public bool TickArmed { get; init; }

    public bool Stopping { get; init; }

    public ImmutableHashSet<string> Warned { get; init; } = ImmutableHashSet<string>.Empty.WithComparer(StringComparer.Ordinal);

    public RefreshLimiter Limiter { get; init; } = RefreshLimiter.Empty;

    public TimeZoneInfo Zone { get; init; } = TimeZoneInfo.Utc;

    public long TickMs { get; init; } = JobKeys.DefaultTickMs;

    public string LogDir { get; init; } = "";

    public string GrantsDir { get; init; } = "";

    public bool IsRunning(string label) => Runs.ContainsKey(label);

    public long? RunIdOf(string label) => Runs.TryGetValue(label, out var run) ? run.RunId : null;

    public JobRun? FindByKey(string key)
    {
        foreach (var run in Runs.Values)
        {
            if (run.Key == key)
                return run;
        }
        return null;
    }
}

public static class JobKeys
{
    public const long DefaultTickMs = 30_000;
    public const string ChildPrefix = "job:";
    public const string Tick = "job-tick";
    public const string StopGrace = "job-stop-grace";
    public const string TimeoutPrefix = "job-timeout:";

    public static string Run(string label, long runId) => $"{ChildPrefix}run:{label}:{runId}";

    public static string Service(string label, long runId) => $"{ChildPrefix}service:{label}:{runId}";

    public static string Timeout(string label, long runId) => $"{TimeoutPrefix}{label}:{runId}";
}
