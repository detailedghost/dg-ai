using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Direct.Link;

/// <summary>One contact machine, with the key and the relays that reach it.</summary>
internal sealed record LinkPeer(
    string Npub,
    string Pub,
    KeyEntry Key,
    string ContactKeyId,
    IReadOnlyList<string> Relays
)
{
    public bool IsLower => string.CompareOrdinal(Key.Pub, Pub) < 0;

    public LinkRole Role => IsLower ? LinkRole.Client : LinkRole.Server;

    /// <summary>True when an offer to the other one still reaches this one.</summary>
    public bool IsSame(LinkPeer other) =>
        Pub == other.Pub
        && ContactKeyId == other.ContactKeyId
        && Key.Id == other.Key.Id
        && Key.Pub == other.Key.Pub
        && RelayLists.Same(Relays, other.Relays);

    /// <param name="keyId">The key that the peer wrote to, or null for the key of the contact.</param>
    public static LinkPeer? Find(
        PhoneDb db,
        IReadOnlyList<KeyEntry> keys,
        string npub,
        string? keyId = null
    )
    {
        if (PhoneStore.FindContactByNpub(db, npub) is not { } contact)
            return null;
        var wanted = keyId ?? contact.KeyId;
        var pub = NpubCodec.ToHex(npub);
        foreach (var key in keys)
        {
            if (key.Id == wanted)
                return key.Pub == pub
                    ? null
                    : new LinkPeer(npub, pub, key, contact.KeyId, PhoneStore.ContactRelays(db, npub));
        }
        return null;
    }
}
