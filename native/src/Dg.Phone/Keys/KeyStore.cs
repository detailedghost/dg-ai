using Dg.Core.Credentials;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Keys;

public sealed class KeyStore(PhoneDb db, ICredentialStore credentials) : IKeySource
{
    public const string GrantPrefix = "phone-friend";

    public static string CredentialName(string id) => $"{GrantPrefix}/{id}/nostr-key";

    public async ValueTask<LoadedKey?> LoadAsync(string id, CancellationToken cancellationToken)
    {
        ArgumentNullException.ThrowIfNull(id);
        var row = db.GetKey(id);
        if (row is { Nsec: { } nsec })
        {
            var (secret, pub) = DecodeFile(id, nsec);
            return new LoadedKey(secret, KeyStoreMode.File) { PubHex = pub };
        }
        if (row is { InStore: 1 })
        {
            var (secret, pub) = await ReadStoreCoreAsync(id, cancellationToken);
            return new LoadedKey(secret, KeyStoreMode.Store) { PubHex = pub };
        }
        return null;
    }

    public async ValueTask<LoadedKeys> LoadAllAsync(CancellationToken cancellationToken)
    {
        List<KeyEntry> keys = [];
        List<string> unreadable = [];
        foreach (var id in db.ListKeyIds())
        {
            try
            {
                if (await LoadAsync(id, cancellationToken) is { } loaded)
                    keys.Add(
                        new KeyEntry(
                            id,
                            loaded.PubHex ?? Convert.ToHexStringLower(Schnorr.GetPublicKey(loaded.Secret)),
                            loaded.Secret
                        )
                    );
            }
            catch (Exception e) when (e is not OperationCanceledException)
            {
                unreadable.Add(id);
            }
        }
        return new LoadedKeys(keys, unreadable);
    }

    public async ValueTask<LoadedKey?> LoadNumberKeyAsync(CancellationToken cancellationToken) =>
        PhoneStore.NumberKeyId(db) is { } id ? await LoadAsync(id, cancellationToken) : null;

    private static (byte[] Secret, string Pub) Usable(byte[] secret) =>
        (secret, Convert.ToHexStringLower(Schnorr.GetPublicKey(secret)));

    private static (byte[] Secret, string Pub) DecodeFile(string id, string nsec)
    {
        try
        {
            return Usable(Nip19.DecodeNsec(nsec));
        }
        catch (NostrCryptoException)
        {
            throw new KeyException(
                $"the phone database does not hold a valid nsec for key \"{id}\""
            );
        }
    }

    internal async ValueTask<byte[]> ReadStoreAsync(string id, CancellationToken cancellationToken) =>
        (await ReadStoreCoreAsync(id, cancellationToken).ConfigureAwait(false)).Secret;

    private async ValueTask<(byte[] Secret, string Pub)> ReadStoreCoreAsync(string id, CancellationToken cancellationToken)
    {
        var name = CredentialName(id);
        try
        {
            var value = await credentials.GetAsync(name, cancellationToken)
                ?? throw new KeyException($"the dg credential store has no {name}");
            try
            {
                return Usable(Nip19.DecodeNsec(value.Trim()));
            }
            catch (NostrCryptoException)
            {
                throw new KeyException($"the credential {name} does not hold a valid nsec");
            }
        }
        catch (KeyException e) when (e.Message.Contains(name, StringComparison.Ordinal))
        {
            throw;
        }
        catch (Exception e) when (e is not OperationCanceledException)
        {
            throw new KeyException(
                $"your phone key is in the dg credential store, which is not reachable: {e.Message}"
            );
        }
    }
}
