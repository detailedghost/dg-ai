using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

internal sealed class FakeVault : IVaultGrant, IVaultSession
{
    private readonly Lock _gate = new();

    public Dictionary<string, string> Store { get; } = new(StringComparer.Ordinal);

    public List<string> Writes { get; } = [];

    public List<string> Grants { get; } = [];

    public List<string> Deleted { get; } = [];

    public bool GrantMissing { get; set; }

    public bool ListFails { get; set; }

    public bool SessionReadFails { get; set; }

    public bool SessionDown { get; set; }

    public Func<string, Exception?>? SetFault { get; set; }

    public int GrantReads { get; private set; }

    public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            GrantReads++;
            if (GrantMissing)
                throw new InvalidOperationException("no credential grant for phone-vault");
            return ValueTask.FromResult(Store.TryGetValue(name, out var value) ? value : null);
        }
    }

    public ValueTask<IReadOnlyList<string>> ListNamesAsync(CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (ListFails || GrantMissing)
                throw new InvalidOperationException("list failed");
            return ValueTask.FromResult<IReadOnlyList<string>>([.. Store.Keys]);
        }
    }

    public ValueTask SetAsync(string name, string value, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (SessionDown)
                throw new IOException("no dg session");
            if (SetFault?.Invoke(name) is { } fault)
                throw fault;
            Store[name] = value;
            Writes.Add(name);
        }
        return ValueTask.CompletedTask;
    }

    public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (SessionDown)
                throw new IOException("no dg session");
            Grants.Add(prefix);
            GrantMissing = false;
        }
        return ValueTask.CompletedTask;
    }

    public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (SessionDown)
                throw new IOException("no dg session");
            Deleted.Add(name);
            return ValueTask.FromResult(Store.Remove(name));
        }
    }

    ValueTask<string?> IVaultSession.GetAsync(string name, CancellationToken cancellationToken)
    {
        lock (_gate)
        {
            if (SessionReadFails || SessionDown)
                throw new IOException("session read failed");
            return ValueTask.FromResult(Store.TryGetValue(name, out var value) ? value : null);
        }
    }
}
