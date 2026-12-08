using System.Buffers;
using System.Diagnostics.CodeAnalysis;
using System.Security.Cryptography;
using Dg.Phone.Crypto;

namespace Dg.Phone.Nostr;

public static class Nip59
{
    private static readonly SearchValues<char> LowerHex = SearchValues.Create("0123456789abcdef");

    public static KeyEntry? PickKey(NostrEvent wrap, IReadOnlyList<KeyEntry> keys)
    {
        ArgumentNullException.ThrowIfNull(wrap);
        ArgumentNullException.ThrowIfNull(keys);
        if (AddressedTo(wrap.Tags) is not { } addressed)
            return null;
        for (var i = 0; i < keys.Count; i++)
        {
            if (string.Equals(keys[i].Pub, addressed, StringComparison.Ordinal))
                return keys[i];
        }
        return null;
    }

    public static UnwrapResult Unwrap(NostrEvent wrap, IReadOnlyList<KeyEntry> keys) =>
        PickKey(wrap, keys) is { } key
            ? Open(wrap, key)
            : UnwrapResult.Rejected(UnwrapRejection.NoMatchingKey);

    private static UnwrapResult Open(NostrEvent wrap, KeyEntry key)
    {
        if (wrap.Kind is not (NostrKinds.GiftWrap or NostrKinds.EphemeralGiftWrap))
            return UnwrapResult.Rejected(UnwrapRejection.WrapKind);
        if (!TryDecrypt(wrap.Content, key.Secret, wrap.Pubkey, out var sealJson))
            return UnwrapResult.Rejected(UnwrapRejection.WrapDecrypt);
        if (!NostrJson.TryParse(sealJson, out var seal))
            return UnwrapResult.Rejected(UnwrapRejection.SealMalformed);
        if (seal.Kind != NostrKinds.Seal)
            return UnwrapResult.Rejected(UnwrapRejection.SealKind);
        if (!HasValidSignature(seal))
            return UnwrapResult.Rejected(UnwrapRejection.SealSignature);
        if (!TryDecrypt(seal.Content, key.Secret, seal.Pubkey, out var rumorJson))
            return UnwrapResult.Rejected(UnwrapRejection.SealDecrypt);
        if (!NostrJson.TryParse(rumorJson, out var rumor))
            return UnwrapResult.Rejected(UnwrapRejection.RumorMalformed);
        if (!string.Equals(rumor.Pubkey, seal.Pubkey, StringComparison.Ordinal))
            return UnwrapResult.Rejected(UnwrapRejection.RumorPubkey);
        if (wrap.Kind == NostrKinds.EphemeralGiftWrap && !IsPresenceBeat(rumor))
            return UnwrapResult.Rejected(UnwrapRejection.NotPresenceBeat);
        return UnwrapResult.Opened(key, rumor);
    }

    private static string? AddressedTo(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        for (var i = 0; i < tags.Count; i++)
        {
            var tag = tags[i];
            if (tag.Count > 0 && tag[0] == "p")
                return tag.Count > 1 ? tag[1] : null;
        }
        return null;
    }

    private static bool TryDecrypt(
        string payload,
        byte[] secret,
        string peerPub,
        [NotNullWhen(true)] out string? plaintext
    )
    {
        plaintext = null;
        Span<byte> peer = stackalloc byte[Schnorr.PublicKeySize];
        if (!Hex.TryDecode(peerPub, peer))
            return false;
        byte[]? conversation = null;
        try
        {
            conversation = Nip44.GetConversationKey(secret, peer);
            plaintext = Nip44.Decrypt(payload, conversation);
            return true;
        }
        catch (NostrCryptoException)
        {
            return false;
        }
        finally
        {
            if (conversation is not null)
                CryptographicOperations.ZeroMemory(conversation);
        }
    }

    private static bool HasValidSignature(NostrEvent seal)
    {
        if (
            seal.Id is null
            || seal.Sig is null
            || seal.Pubkey.Length != Schnorr.PublicKeySize * 2
            || seal.Pubkey.AsSpan().ContainsAnyExcept(LowerHex)
        )
            return false;
        var id = EventId.Compute(
            seal.Pubkey,
            seal.CreatedAt,
            seal.Kind,
            seal.Tags,
            seal.Content
        );
        if (!string.Equals(id, seal.Id, StringComparison.Ordinal))
            return false;
        Span<byte> signature = stackalloc byte[Schnorr.SignatureSize];
        Span<byte> message = stackalloc byte[Schnorr.MessageSize];
        Span<byte> publicKey = stackalloc byte[Schnorr.PublicKeySize];
        return Hex.TryDecode(seal.Sig, signature)
            && Hex.TryDecode(id, message)
            && Hex.TryDecode(seal.Pubkey, publicKey)
            && Schnorr.Verify(signature, message, publicKey);
    }

    private static bool IsPresenceBeat(NostrEvent rumor)
    {
        if (rumor.Kind != NostrKinds.Presence)
            return false;
        for (var i = 0; i < rumor.Tags.Count; i++)
        {
            var tag = rumor.Tags[i];
            if (tag.Count > 0 && tag[0] == NostrTags.Ack)
                return false;
        }
        return true;
    }
}
