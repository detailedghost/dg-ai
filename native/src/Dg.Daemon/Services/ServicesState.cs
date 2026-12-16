using System.Collections.Immutable;

namespace Dg.Daemon.Services;

public enum ServiceRunState
{
    Running,
    Backoff,
    Stopped,
}

/// <summary>The supervisor entry of one continuous job: its run, its backoff counters and the requests that wait for it.</summary>
public sealed record ServiceEntry(string Label, ServiceRunState State, long RunId)
{
    public string? Key { get; init; }

    public int Restarts { get; init; }

    public int Failures { get; init; }

    public DateTimeOffset? StartedAt { get; init; }

    public string? LastExit { get; init; }

    public bool Stopping { get; init; }

    public long StopTimeoutMs { get; init; }

    public int? Pid { get; init; }

    /// <summary>False until the first child of this entry reports its pid.</summary>
    public bool Launched { get; init; }

    public bool Autostart { get; init; }

    public long? StartRequest { get; init; }

    public ImmutableList<long> StopRequests { get; init; } = [];

    public string BackoffKey => $"{ServicesReducer.BackoffPrefix}{Label}:{RunId}";
}

public sealed record ServicesState
{
    public static ServicesState Empty { get; } = new();

    public ImmutableDictionary<string, ServiceEntry> Entries { get; init; } =
        ImmutableDictionary<string, ServiceEntry>.Empty.WithComparers(StringComparer.Ordinal);

    public long NextRunId { get; init; }

    public int RunningCount
    {
        get
        {
            var count = 0;
            foreach (var entry in Entries.Values)
            {
                if (entry.State != ServiceRunState.Stopped)
                    count++;
            }
            return count;
        }
    }

    public ServiceEntry? Get(string label) => Entries.TryGetValue(label, out var entry) ? entry : null;

    public ServiceEntry? FindByKey(string key)
    {
        foreach (var entry in Entries.Values)
        {
            if (entry.Key == key)
                return entry;
        }
        return null;
    }

    public ServicesState With(ServiceEntry entry) => this with { Entries = Entries.SetItem(entry.Label, entry) };
}
