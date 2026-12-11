namespace Dg.Daemon.Store;

internal static class ArchiveRetention
{
    public static List<string> IdsToDrop(IReadOnlyList<(string Id, long ArchivedAt)> rows, long nowMs, int maxRows, long ttlMs)
    {
        var dropped = new List<string>();
        var fresh = new List<(string Id, long ArchivedAt, int Order)>();
        foreach (var (id, archivedAt) in rows)
        {
            if (nowMs - archivedAt >= ttlMs)
                dropped.Add(id);
            else
                fresh.Add((id, archivedAt, fresh.Count));
        }
        fresh.Sort(static (left, right) => right.ArchivedAt != left.ArchivedAt ? right.ArchivedAt.CompareTo(left.ArchivedAt) : left.Order.CompareTo(right.Order));
        for (var i = Math.Max(maxRows, 0); i < fresh.Count; i++)
            dropped.Add(fresh[i].Id);
        return dropped;
    }
}
