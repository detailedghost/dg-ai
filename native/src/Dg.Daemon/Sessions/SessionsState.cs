using Dg.Daemon.Http;

namespace Dg.Daemon.Sessions;

public sealed record MaintenanceRun(long? RequestId, IReadOnlyList<string> Closed);

public enum CloseFollow
{
    None,
    StageDone,
    Clear,
    Sweep,
}


public sealed record SessionsState
{
    public const long WalCheckpointPageThreshold = 1_000;

    public static SessionsState Empty { get; } = new();

    public IReadOnlyList<SessionRecord> Records { get; init; } = [];

    public SessionConfig Config { get; init; } = new();

    public long LastRowPruneAt { get; init; }

    public long? IdleDueAt { get; init; }

    public bool SweepArmed { get; init; }

    public MaintenanceRun? Maintenance { get; init; }

    public bool CloseAborted { get; init; }

    public int ActiveCount
    {
        get
        {
            var count = 0;
            foreach (var record in Records)
            {
                if (record.State == SessionState.Active)
                    count++;
            }
            return count;
        }
    }

    public SessionRecord? Get(string sessionId)
    {
        foreach (var record in Records)
        {
            if (record.SessionId == sessionId)
                return record;
        }
        return null;
    }

    public IReadOnlyList<SessionRecord> Active()
    {
        var active = new List<SessionRecord>(Records.Count);
        foreach (var record in Records)
        {
            if (record.State == SessionState.Active)
                active.Add(record);
        }
        return active;
    }

    public IReadOnlyList<SessionSummary> List()
    {
        var summaries = new List<SessionSummary>(Records.Count);
        foreach (var record in Records)
        {
            if (record.State == SessionState.Active)
                summaries.Add(
                    new SessionSummary(
                        record.SessionId,
                        record.AgentIdentity,
                        record.FriendlyName,
                        record.Role,
                        record.Presence,
                        record.Workset
                    )
                );
        }
        return summaries;
    }

    public bool TokenIsLive(string token) => FindActiveByToken(token) is not null;

    public SessionRecord? FindActiveByToken(string token)
    {
        SessionRecord? live = null;
        foreach (var record in Records)
        {
            if (record.State == SessionState.Active && TokenEquality.Equal(record.Token.Reveal(), token))
                live ??= record;
        }
        return live;
    }

    public HashSet<string> ActiveNames()
    {
        var names = new HashSet<string>(StringComparer.Ordinal);
        foreach (var record in Records)
        {
            if (record.State == SessionState.Active)
                names.Add(record.FriendlyName);
        }
        return names;
    }

    public SessionsState Put(SessionRecord record)
    {
        var next = new List<SessionRecord>(Records.Count + 1);
        var replaced = false;
        foreach (var existing in Records)
        {
            if (existing.SessionId == record.SessionId)
            {
                next.Add(record);
                replaced = true;
            }
            else
                next.Add(existing);
        }
        if (!replaced)
            next.Add(record);
        return this with { Records = next };
    }

    public SessionsState Evict(Func<SessionRecord, bool> expired)
    {
        var kept = new List<SessionRecord>(Records.Count);
        foreach (var record in Records)
        {
            if (!expired(record))
                kept.Add(record);
        }
        return kept.Count == Records.Count ? this : this with { Records = kept };
    }
}
