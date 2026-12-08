namespace Dg.Phone.Receive;

public sealed record DiscoveredAgent(
    string Runtime,
    string Name,
    string Handle,
    bool Current,
    long? ActiveAt = null
);

public interface IAgentDiscovery
{
    IReadOnlyList<DiscoveredAgent> Discover();
}

public static class AgentNames
{
    public const long RosterActiveWindowSeconds = 24 * 60 * 60;

    public static bool RosterEligible(DiscoveredAgent agent, long now) =>
        agent.Current || agent.ActiveAt is not { } at || now - at <= RosterActiveWindowSeconds;

    public static bool PreferNewer(long? nextActive, int nextIndex, long? prevActive, int prevIndex)
    {
        if (nextActive is { } next && prevActive is { } prev)
        {
            if (next > prev)
                return true;
            if (next < prev)
                return false;
        }
        else if (nextActive is not null && prevActive is null)
        {
            return true;
        }
        else if (nextActive is null && prevActive is not null)
        {
            return false;
        }
        return nextIndex > prevIndex;
    }

    public static List<DiscoveredAgent> ForRoster(
        IReadOnlyList<DiscoveredAgent> agents,
        int limit,
        long now
    )
    {
        ArgumentNullException.ThrowIfNull(agents);
        List<DiscoveredAgent> ranked = [];
        if (limit <= 0)
            return ranked;
        foreach (var agent in agents)
        {
            if (RosterEligible(agent, now))
                ranked.Add(agent);
        }
        ranked.Sort(Compare);
        HashSet<string> seen = new(StringComparer.Ordinal);
        List<DiscoveredAgent> result = [];
        foreach (var agent in ranked)
        {
            if (!seen.Add(agent.Handle))
                continue;
            if (result.Count >= limit)
                break;
            result.Add(agent);
        }
        return result;
    }

    private static int Compare(DiscoveredAgent left, DiscoveredAgent right)
    {
        if (left.Current != right.Current)
            return left.Current ? -1 : 1;
        var leftAt = left.ActiveAt ?? long.MinValue;
        var rightAt = right.ActiveAt ?? long.MinValue;
        if (leftAt != rightAt)
            return rightAt.CompareTo(leftAt);
        var byHandle = string.CompareOrdinal(left.Handle, right.Handle);
        return byHandle != 0 ? byHandle : string.CompareOrdinal(left.Runtime, right.Runtime);
    }
}
