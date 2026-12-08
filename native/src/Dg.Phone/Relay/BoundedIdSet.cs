namespace Dg.Phone.Relay;

public sealed class BoundedIdSet
{
    private readonly int _limit;
    private readonly HashSet<string> _held = new(StringComparer.Ordinal);
    private readonly Queue<string> _order = new();

    public BoundedIdSet(int limit, IEnumerable<string>? initial = null)
    {
        _limit = limit;
        if (initial is null)
            return;
        foreach (var id in initial)
            Add(id);
    }

    public int Count => _held.Count;

    public bool Contains(string id) => _held.Contains(id);

    public bool Add(string id)
    {
        if (!_held.Add(id))
            return false;
        _order.Enqueue(id);
        if (_held.Count > _limit)
            _held.Remove(_order.Dequeue());
        return true;
    }
}
