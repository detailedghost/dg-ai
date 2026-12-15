using System.Collections;

namespace Dg.Phone.Tests.Relay;

internal sealed class ConcurrentLog<T> : IReadOnlyList<T>
{
    private readonly Lock _gate = new();
    private readonly List<T> _items = [];

    public int Count
    {
        get
        {
            lock (_gate)
                return _items.Count;
        }
    }

    public T this[int index]
    {
        get
        {
            lock (_gate)
                return _items[index];
        }
    }

    public void Add(T item)
    {
        lock (_gate)
            _items.Add(item);
    }

    public void AddRange(IEnumerable<T> items)
    {
        lock (_gate)
            _items.AddRange(items);
    }

    public IEnumerator<T> GetEnumerator()
    {
        T[] snapshot;
        lock (_gate)
            snapshot = [.. _items];
        return ((IEnumerable<T>)snapshot).GetEnumerator();
    }

    IEnumerator IEnumerable.GetEnumerator() => GetEnumerator();
}
