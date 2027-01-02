using Dg.Phone.Crypto;
using Dg.Phone.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Keys;

/// <summary>Deletes the keys of old agents that nothing has used for <see cref="PhoneDb.UnusedKeySeconds"/>, or <see cref="PhoneDb.UnusedKeyLimitSeconds"/> when a machine does not answer.</summary>
internal sealed class KeyRetirer(PhoneDb db, KeyStore keys, IKeyVault vault, string phoneRoot)
{
    /// <param name="askPeers">Returns the time of the oldest roster that a paired machine applied. It asks the machines that have one older than the given time.</param>
    public async ValueTask RetireAsync(
        Func<long, CancellationToken, ValueTask<long>> askPeers,
        CancellationToken cancellationToken
    )
    {
        foreach (var pending in db.RetiringKeys())
            await LockedAsync(() => FinishAsync(pending, cancellationToken), cancellationToken);
        var unused = db.NoteUnusedKeys();
        if (unused.Count == 0)
            return;
        var newest = 0L;
        foreach (var key in unused)
            newest = Math.Max(newest, key.Since);
        var answered = Math.Min(await askPeers(newest, cancellationToken), db.Now - PhoneDb.UnusedKeySeconds);
        var limit = Math.Max(answered, db.Now - PhoneDb.UnusedKeyLimitSeconds);
        foreach (var key in unused)
        {
            if (key.Since <= limit)
                await LockedAsync(() => RemoveAsync(key.Id, cancellationToken), cancellationToken);
        }
    }

    private async ValueTask LockedAsync(Func<ValueTask<bool>> work, CancellationToken cancellationToken)
    {
        try
        {
            await FileLock.WithAsync(phoneRoot, KeyEnsurer.LockFile, KeyEnsurer.LockBusy, work, cancellationToken);
        }
        catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException)) { }
    }

    private async ValueTask<bool> RemoveAsync(string id, CancellationToken cancellationToken)
    {
        if (await keys.LoadAsync(id, cancellationToken) is not { } loaded)
            return false;
        if (loaded.Mode == KeyStoreMode.File)
        {
            if (!db.RemoveUnusedKey(id, null))
                return false;
            PhoneStore.RetryPendingCheckpoint(db);
            return true;
        }
        if (!await vault.HasSessionAsync(cancellationToken) || !db.RemoveUnusedKey(id, loaded.ToEntry(id).Pub))
            return false;
        try
        {
            await vault.DeleteAsync(KeyStore.CredentialName(id), cancellationToken);
            PhoneStore.ForgetUnfinishedKey(db, id);
            db.ForgetRetiringKey(id);
            return true;
        }
        catch
        {
            PhoneStore.MarkKeyInStore(db, id, loaded.Secret);
            throw;
        }
    }

    /// <summary>Deletes the stored secret of a key whose row is gone, unless a key row uses that secret again.</summary>
    private async ValueTask<bool> FinishAsync(RetiringKey pending, CancellationToken cancellationToken)
    {
        var row = db.GetKey(pending.Id);
        if (row is not null && (row.Nsec is null || HoldsPublicKey(row.Nsec, pending.Pub)))
        {
            db.ForgetRetiringKey(pending.Id);
            return true;
        }
        if (!await vault.HasSessionAsync(cancellationToken))
            return false;
        var name = KeyStore.CredentialName(pending.Id);
        if (await vault.GetAsync(name, cancellationToken) is { } held && HoldsPublicKey(held, pending.Pub))
            await vault.DeleteAsync(name, cancellationToken);
        if (PhoneStore.ReadUnfinishedKey(db, pending.Id) == pending.Pub)
            PhoneStore.ForgetUnfinishedKey(db, pending.Id);
        db.ForgetRetiringKey(pending.Id);
        return true;
    }

    private static bool HoldsPublicKey(string nsec, string pub)
    {
        try
        {
            return Convert.ToHexStringLower(Schnorr.GetPublicKey(Nip19.DecodeNsec(nsec.Trim()))) == pub;
        }
        catch (NostrCryptoException)
        {
            return false;
        }
    }
}
