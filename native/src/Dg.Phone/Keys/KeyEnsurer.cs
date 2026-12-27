using System.Security.Cryptography;
using Dg.Phone.Crypto;
using Dg.Phone.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Keys;

internal sealed class KeyEnsurer(
    PhoneDb db,
    KeyStore keys,
    IKeyVault vault,
    string phoneRoot,
    Action<string>? writeErr,
    TimeSpan? lockWait = null
)
{
    private const string LockFile = "number-key.lock";
    private const string LockBusy = "another dg process is making or moving the phone key; try again";

    public async ValueTask<LoadedKey> EnsureAsync(string id, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(id);
        PhoneStore.RetryPendingCheckpoint(db);
        var existing = await keys.LoadAsync(id, cancellationToken);
        if (existing is { Mode: KeyStoreMode.Store })
            return existing;
        var session = await HasSessionAsync(cancellationToken);
        if (existing is not null && !session)
            return existing;
        return await FileLock.WithAsync(
            phoneRoot,
            LockFile,
            LockBusy,
            () => MakeOrMoveAsync(id, session, existing, cancellationToken),
            cancellationToken,
            lockWait
        );
    }

    private async ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken)
    {
        try
        {
            return await vault.HasSessionAsync(cancellationToken);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            return false;
        }
    }

    private async ValueTask<LoadedKey?> ReloadAsync(string id, LoadedKey? held, CancellationToken cancellationToken)
    {
        try
        {
            return await keys.LoadAsync(id, cancellationToken);
        }
        catch (Exception e)
            when (held is not null
                && e is not (OperationCanceledException or OutOfMemoryException)
                && db.GetKey(id) is { Nsec: null, InStore: 1 }
            )
        {
            return held with { Mode = KeyStoreMode.Store };
        }
    }

    private async ValueTask<LoadedKey> MakeOrMoveAsync(
        string id,
        bool session,
        LoadedKey? held,
        CancellationToken cancellationToken
    )
    {
        var existing = await ReloadAsync(id, held, cancellationToken);
        if (existing is { Mode: KeyStoreMode.Store })
            return existing;
        if (existing is not null)
            return session && await PutInStoreAsync(id, existing.Secret, created: false, cancellationToken)
                ? existing with { Mode = KeyStoreMode.Store }
                : existing;
        byte[]? unfinished = null;
        try
        {
            if (session)
                unfinished = await ResumeAsync(id, cancellationToken);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            ReportNotTaken(e);
            session = false;
        }
        var secret = unfinished ?? NewSecret();
        return session && await PutInStoreAsync(id, secret, created: true, cancellationToken)
            ? new LoadedKey(secret, KeyStoreMode.Store)
            : await MakeFileKeyAsync(id, secret, cancellationToken);
    }

    private async ValueTask<LoadedKey> MakeFileKeyAsync(string id, byte[] secret, CancellationToken cancellationToken)
    {
        db.EnsureKeyRow(id, () => (Nip19.EncodeNsec(secret), 0));
        return await keys.LoadAsync(id, cancellationToken)
            ?? new LoadedKey(await keys.ReadStoreAsync(id, cancellationToken), KeyStoreMode.Store);
    }

    private async ValueTask<bool> PutInStoreAsync(
        string id,
        byte[] secret,
        bool created,
        CancellationToken cancellationToken
    )
    {
        var name = KeyStore.CredentialName(id);
        var nsec = Nip19.EncodeNsec(secret);
        var wrote = false;
        try
        {
            var held = await vault.GetAsync(name, cancellationToken);
            if (!created && held is not null && !HoldsSameKey(held, secret) && UnfinishedKey(id, held) is not null)
            {
                await vault.DeleteAsync(name, cancellationToken);
                held = null;
            }
            if (held is not null && !HoldsSameKey(held, secret))
            {
                if (PhoneStore.TakeKeyConflictWarning(db, id))
                    writeErr?.Invoke(
                        "phone: the dg credential store already holds a different key for this number, so the key stays in the phone database"
                    );
                return false;
            }
            if (held is null)
            {
                if (created)
                    PhoneStore.SaveUnfinishedKey(db, id, PublicKey(secret));
                wrote = true;
                await vault.SetAsync(name, nsec, cancellationToken);
            }
            await vault.GrantAsync(KeyStore.GrantPrefix, cancellationToken);
            var stored = await keys.ReadStoreAsync(id, cancellationToken);
            if (!CryptographicOperations.FixedTimeEquals(stored, secret))
                return false;
            if (PhoneStore.MarkKeyInStore(db, id, secret))
                return true;
            if (wrote && created)
                await CleanUpOrphanAsync(name, nsec, cancellationToken);
            return false;
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException))
        {
            if (wrote && created)
                await CleanUpOrphanAsync(name, nsec, cancellationToken);
            ReportNotTaken(e);
            return false;
        }
    }

    private void ReportNotTaken(Exception e) =>
        writeErr?.Invoke(
            $"phone: the dg credential store did not take the key, so it stays in the phone database: {e.Message}"
        );

    private async ValueTask<byte[]?> ResumeAsync(string id, CancellationToken cancellationToken)
    {
        if (PhoneStore.ReadUnfinishedKey(db, id) is null)
            return null;
        return await vault.GetAsync(KeyStore.CredentialName(id), cancellationToken) is { } held
            ? UnfinishedKey(id, held)
            : null;
    }

    /// <summary>The held secret when an earlier call made it and stopped before it saved a key row.</summary>
    private byte[]? UnfinishedKey(string id, string held)
    {
        if (PhoneStore.ReadUnfinishedKey(db, id) is not { } pending)
            return null;
        try
        {
            var secret = Nip19.DecodeNsec(held.Trim());
            return PublicKey(secret) == pending ? secret : null;
        }
        catch (NostrCryptoException)
        {
            return null;
        }
    }

    private static string PublicKey(byte[] secret) => Convert.ToHexStringLower(Schnorr.GetPublicKey(secret));

    private static bool HoldsSameKey(string held, byte[] secret)
    {
        try
        {
            return CryptographicOperations.FixedTimeEquals(Nip19.DecodeNsec(held.Trim()), secret);
        }
        catch (NostrCryptoException)
        {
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
