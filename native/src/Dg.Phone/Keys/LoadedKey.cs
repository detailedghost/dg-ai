using Dg.Phone.Crypto;
using Dg.Phone.Nostr;

namespace Dg.Phone.Keys;

public enum KeyStoreMode
{
    Store,
    File,
}

public sealed record LoadedKey(byte[] Secret, KeyStoreMode Mode)
{
    public string? PubHex { get; init; }

    internal KeyEntry ToEntry(string id) =>
        new(id, PubHex ?? Convert.ToHexStringLower(Schnorr.GetPublicKey(Secret)), Secret);
}

public sealed record LoadedKeys(IReadOnlyList<KeyEntry> Keys, IReadOnlyList<string> Unreadable);
