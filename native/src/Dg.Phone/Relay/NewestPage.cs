using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

/// <summary>Holds the newest events of one query in arrival order, at most <paramref name="limit"/>. At one time the lowest id comes first.</summary>
internal sealed class NewestPage(int limit)
{
    private readonly List<NostrEvent> _held = [];
    private readonly HashSet<string> _ids = new(StringComparer.Ordinal);

    public void Add(NostrEvent value)
    {
        lock (_held)
        {
            if (!_ids.Add(value.Id!))
                return;
            _held.Add(value);
            if (_held.Count - limit > limit / 8)
                Trim();
        }
    }

    public IReadOnlyList<NostrEvent> InArrivalOrder()
    {
        lock (_held)
        {
            if (_held.Count > limit)
                Trim();
            return [.. _held];
        }
    }

    private void Trim()
    {
        List<NostrEvent> newestFirst = [.. _held];
        newestFirst.Sort(NewestFirst);
        var last = newestFirst[limit - 1];
        _held.RemoveAll(value => NewestFirst(value, last) > 0 && _ids.Remove(value.Id!));
    }

    private static int NewestFirst(NostrEvent left, NostrEvent right) =>
        left.CreatedAt != right.CreatedAt
            ? right.CreatedAt.CompareTo(left.CreatedAt)
            : string.CompareOrdinal(left.Id, right.Id);
}
