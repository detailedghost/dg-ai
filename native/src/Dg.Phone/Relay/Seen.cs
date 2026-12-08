namespace Dg.Phone.Relay;

public sealed record Seen(long Cursor, IReadOnlyList<string> Ids)
{
    public const int IdLimit = 10_000;

    public Seen Remember(long cursor, IEnumerable<string> ids)
    {
        List<string> all = [.. Ids, .. ids];
        return new Seen(cursor, Cap(all));
    }

    public static Seen Merge(Seen caught, Seen current)
    {
        ArgumentNullException.ThrowIfNull(caught);
        ArgumentNullException.ThrowIfNull(current);
        List<string> union = new(caught.Ids.Count + current.Ids.Count);
        HashSet<string> held = new(StringComparer.Ordinal);
        foreach (var id in caught.Ids)
        {
            if (held.Add(id))
                union.Add(id);
        }
        foreach (var id in current.Ids)
        {
            if (held.Add(id))
                union.Add(id);
        }
        return new Seen(Math.Max(caught.Cursor, current.Cursor), Cap(union));
    }

    private static List<string> Cap(List<string> ids) =>
        ids.Count > IdLimit ? ids.GetRange(ids.Count - IdLimit, IdLimit) : ids;
}
