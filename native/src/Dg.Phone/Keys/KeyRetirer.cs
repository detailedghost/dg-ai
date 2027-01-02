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
            if (key.Since > limit)
                continue;
            try
            {
                await FileLock.WithAsync(
                    phoneRoot,
                    KeyEnsurer.LockFile,
                    KeyEnsurer.LockBusy,
                    () => RemoveAsync(key.Id, cancellationToken),
                    cancellationToken
                );
            }
            catch (Exception e) when (e is not (OperationCanceledException or OutOfMemoryException)) { }
        }
    }

    private async ValueTask<LoadedKey?> RemoveAsync(string id, CancellationToken cancellationToken)
    {
        if (await keys.LoadAsync(id, cancellationToken) is not { } loaded)
            return null;
        if (loaded.Mode == KeyStoreMode.File)
            return db.RemoveUnusedKey(id, null) ? loaded : null;
        if (!await vault.HasSessionAsync(cancellationToken) || !db.RemoveUnusedKey(id, loaded.ToEntry(id).Pub))
            return null;
        try
        {
            await vault.DeleteAsync(KeyStore.CredentialName(id), cancellationToken);
            PhoneStore.ForgetUnfinishedKey(db, id);
            return loaded;
        }
        catch
        {
            PhoneStore.MarkKeyInStore(db, id, loaded.Secret);
            throw;
        }
    }
}
