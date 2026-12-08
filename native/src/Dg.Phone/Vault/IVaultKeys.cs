namespace Dg.Phone.Vault;

public interface IVaultKeys
{
    ValueTask<byte[]?> EnsureAsync(string period, CancellationToken cancellationToken);

    ValueTask DropOldAsync(long now, CancellationToken cancellationToken);
}

public interface IVaultSession
{
    ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken);

    ValueTask SetAsync(string name, string value, CancellationToken cancellationToken);

    ValueTask GrantAsync(string prefix, CancellationToken cancellationToken);

    ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken);
}

public interface IVaultGrant
{
    ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken);

    ValueTask<IReadOnlyList<string>> ListNamesAsync(CancellationToken cancellationToken);
}
