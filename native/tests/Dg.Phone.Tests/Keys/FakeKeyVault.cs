using Dg.Core.Credentials;
using Dg.Phone.Keys;

namespace Dg.Phone.Tests.Keys;

internal sealed class FakeKeyVault : IKeyVault, ICredentialStore
{
    public bool Session { get; set; }

    public Exception? SessionFailure { get; set; }

    public Action? OnSessionLookup { get; set; }

    public Dictionary<string, string> Values { get; } = [];

    public List<string> Calls { get; } = [];

    public Exception? SetFailure { get; set; }

    public Func<string, string>? Rewrite { get; set; }

    public bool RefuseNextReadAfterSet { get; set; }

    public bool SetFailsAfterWriting { get; set; }

    public Exception? GetFailure { get; set; }

    public Exception? DeleteFailure { get; set; }

    public TimeSpan SetDelay { get; set; }

    private bool _refuseRead;

    public void RefuseNextRead() => _refuseRead = true;

    public ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken)
    {
        OnSessionLookup?.Invoke();
        return SessionFailure is { } failure ? throw failure : ValueTask.FromResult(Session);
    }

    public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
    {
        if (GetFailure is not null)
            throw GetFailure;
        if (_refuseRead)
        {
            _refuseRead = false;
            throw new IOException("the grant token was rotated");
        }
        return ValueTask.FromResult(Values.TryGetValue(name, out var value) ? value : null);
    }

    public async ValueTask SetAsync(string name, string value, CancellationToken cancellationToken)
    {
        Calls.Add($"set {name}");
        if (SetDelay > TimeSpan.Zero)
            await Task.Delay(SetDelay, cancellationToken);
        if (SetFailure is not null)
            throw SetFailure;
        Values[name] = Rewrite?.Invoke(value) ?? value;
        if (SetFailsAfterWriting)
            throw new IOException("timed out");
        _refuseRead = RefuseNextReadAfterSet;
    }

    public CancellationTokenSource? CancelAfterSet { get; set; }

    public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken)
    {
        CancelAfterSet?.Cancel();
        cancellationToken.ThrowIfCancellationRequested();
        Calls.Add($"grant {prefix}");
        return ValueTask.CompletedTask;
    }

    public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken)
    {
        Calls.Add($"delete {name}");
        if (DeleteFailure is not null)
            throw DeleteFailure;
        return ValueTask.FromResult(Values.Remove(name));
    }
}
