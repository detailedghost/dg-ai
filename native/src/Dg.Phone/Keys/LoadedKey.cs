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
}

public sealed record LoadedKeys(IReadOnlyList<KeyEntry> Keys, IReadOnlyList<string> Unreadable);
