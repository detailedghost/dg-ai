using Dg.Core.Credentials;

namespace Dg.Phone.Tests.Keys;

internal sealed class MemoryCredentials : ICredentialStore
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, string> _values = new(StringComparer.Ordinal);

    public int Reads => Volatile.Read(ref _reads);

    private int _reads;

    public void Set(string name, string value)
    {
        lock (_gate)
            _values[name] = value;
    }

    public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
    {
        cancellationToken.ThrowIfCancellationRequested();
        Interlocked.Increment(ref _reads);
        lock (_gate)
            return ValueTask.FromResult(_values.TryGetValue(name, out var value) ? value : null);
    }
}
