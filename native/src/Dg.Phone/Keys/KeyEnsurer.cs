using System.Security.Cryptography;
using Dg.Phone.Crypto;
using Dg.Phone.Store;

namespace Dg.Phone.Keys;

internal sealed class KeyEnsurer(PhoneDb db, KeyStore keys, IKeyVault vault, Action<string>? writeErr)
{
    public async ValueTask EnsureAsync(string id, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(id);
        var existing = await keys.LoadAsync(id, cancellationToken);
        if (existing is { Mode: KeyStoreMode.Store })
            return;
        var session = await vault.HasSessionAsync(cancellationToken);
        if (existing is not null)
        {
            if (session)
                await PutInStoreAsync(id, existing.Secret, cancellationToken);
            return;
        }
        if (session && await PutInStoreAsync(id, NewSecret(), cancellationToken))
            return;
        var row = db.EnsureKeyRow(id, static () => (Nip19.EncodeNsec(NewSecret()), 0));
        if (row.InStore == 0)
            return;
        await keys.ReadStoreAsync(id, cancellationToken);
    }

    private async ValueTask<bool> PutInStoreAsync(
        string id,
        byte[] secret,
        CancellationToken cancellationToken
    )
    {
        var name = KeyStore.CredentialName(id);
        var nsec = Nip19.EncodeNsec(secret);
        try
        {
            await vault.SetAsync(name, nsec, cancellationToken);
            await vault.GrantAsync(KeyStore.GrantPrefix, cancellationToken);
            var stored = await keys.ReadStoreAsync(id, cancellationToken);
            return CryptographicOperations.FixedTimeEquals(stored, secret)
                && PhoneStore.MarkKeyInStore(db, id, secret);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            await CleanUpOrphanAsync(name, nsec, cancellationToken);
            writeErr?.Invoke(
                $"phone: the dg credential store did not take the key, so it stays in the phone database: {e.Message}"
            );
            return false;
        }
    }

    private async ValueTask CleanUpOrphanAsync(
        string name,
        string ownValue,
        CancellationToken cancellationToken
    )
    {
        try
        {
            if (await vault.GetAsync(name, cancellationToken) == ownValue)
                await vault.DeleteAsync(name, cancellationToken);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException)) { }
    }

    private static byte[] NewSecret()
    {
        while (true)
        {
            var candidate = RandomNumberGenerator.GetBytes(32);
            try
            {
                Schnorr.GetPublicKey(candidate);
                return candidate;
            }
            catch (NostrCryptoException) { }
        }
    }
}
