namespace Dg.Core.Redact;

public sealed class SecretRegistry
{
    private const int MinLength = 8;

    private readonly Lock _gate = new();
    private readonly HashSet<string> _values = new(StringComparer.Ordinal);
    private string[]? _snapshot;

    public static SecretRegistry Default { get; } = new();

    public void Note(string value)
    {
        ArgumentNullException.ThrowIfNull(value);
        if (value.Length < MinLength)
            return;
        lock (_gate)
        {
            if (_values.Add(value))
                _snapshot = null;
        }
    }

    public void Clear()
    {
        lock (_gate)
        {
            _values.Clear();
            _snapshot = null;
        }
    }

    internal string[] Snapshot()
    {
        lock (_gate)
            return _snapshot ??= [.. _values];
    }
}
