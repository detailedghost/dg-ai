namespace Dg.Phone.Receive;

internal sealed class ReplayGuard(long ttlSeconds, int limit)
{
    private readonly Dictionary<string, long> _until = new(StringComparer.Ordinal);
    private readonly Queue<string> _order = new();

    public bool Has(string key, long now)
    {
        while (_order.Count > 0 && _until[_order.Peek()] <= now)
            _until.Remove(_order.Dequeue());
        return _until.ContainsKey(key);
    }

    public void Add(string key, long now)
    {
        if (_until.ContainsKey(key))
        {
            _until[key] = now + ttlSeconds;
            return;
        }
        _until[key] = now + ttlSeconds;
        _order.Enqueue(key);
        if (_until.Count > limit)
            _until.Remove(_order.Dequeue());
    }
}
