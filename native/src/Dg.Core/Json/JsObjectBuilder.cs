namespace Dg.Core.Json;

internal sealed class JsObjectBuilder
{
    private const int LinearLimit = 8;

    private readonly List<KeyValuePair<string, JsValue>> _entries = [];
    private Dictionary<string, int>? _index;

    public void Set(string key, JsValue value)
    {
        var at = Find(key);
        if (at >= 0)
        {
            _entries[at] = new KeyValuePair<string, JsValue>(key, value);
            return;
        }
        _entries.Add(new KeyValuePair<string, JsValue>(key, value));
        if (_index is not null)
            _index[key] = _entries.Count - 1;
        else if (_entries.Count > LinearLimit)
        {
            _index = new Dictionary<string, int>(_entries.Count * 2, StringComparer.Ordinal);
            for (var i = 0; i < _entries.Count; i++)
                _index[_entries[i].Key] = i;
        }
    }

    public KeyValuePair<string, JsValue>[] Build()
    {
        var integerLike = 0;
        foreach (var entry in _entries)
        {
            if (IsArrayIndex(entry.Key, out _))
                integerLike++;
        }
        if (integerLike == 0)
            return _entries.ToArray();
        var indexed = new (uint Index, KeyValuePair<string, JsValue> Entry)[integerLike];
        var others = new List<KeyValuePair<string, JsValue>>(_entries.Count - integerLike);
        var next = 0;
        foreach (var entry in _entries)
        {
            if (IsArrayIndex(entry.Key, out var number))
                indexed[next++] = (number, entry);
            else
                others.Add(entry);
        }
        Array.Sort(indexed, static (a, b) => a.Index.CompareTo(b.Index));
        var ordered = new KeyValuePair<string, JsValue>[_entries.Count];
        for (var i = 0; i < indexed.Length; i++)
            ordered[i] = indexed[i].Entry;
        others.CopyTo(ordered, indexed.Length);
        return ordered;
    }

    private int Find(string key)
    {
        if (_index is not null)
            return _index.TryGetValue(key, out var found) ? found : -1;
        for (var i = 0; i < _entries.Count; i++)
        {
            if (string.Equals(_entries[i].Key, key, StringComparison.Ordinal))
                return i;
        }
        return -1;
    }

    private static bool IsArrayIndex(string key, out uint number)
    {
        number = 0;
        if (key.Length is 0 or > 10 || key[0] is < '0' or > '9' || (key[0] == '0' && key.Length > 1))
            return false;
        ulong total = 0;
        foreach (var c in key)
        {
            if (c is < '0' or > '9')
                return false;
            total = total * 10 + (ulong)(c - '0');
        }
        if (total >= uint.MaxValue)
            return false;
        number = (uint)total;
        return true;
    }
}
