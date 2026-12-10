namespace Dg.Phone.Discovery;

internal readonly record struct FileStamp(long Ticks, long Length);

internal sealed class FileCache<T>
    where T : class
{
    private sealed record Entry(FileStamp Stamp, T? Value);

    private Dictionary<string, Entry> _current = new(StringComparer.Ordinal);
    private Dictionary<string, Entry> _next = new(StringComparer.Ordinal);

    public bool TryGet(string path, FileStamp stamp, out T? value)
    {
        if (_current.TryGetValue(path, out var hit) && hit.Stamp == stamp)
        {
            _next[path] = hit;
            value = hit.Value;
            return true;
        }
        value = null;
        return false;
    }

    public T? Stale(string path)
    {
        if (!_current.TryGetValue(path, out var hit))
            return null;
        _next[path] = hit;
        return hit.Value;
    }

    public void Keep(string path, FileStamp stamp, T? value) => _next[path] = new Entry(stamp, value);

    public void Commit() => (_current, _next) = (_next, _current);

    public void Discard() => _next.Clear();
}
