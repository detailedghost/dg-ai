using System.Buffers;
using Dg.Phone.Crypto;

namespace Dg.Phone.Nostr;

internal static class EventSignature
{
    private static readonly SearchValues<char> LowerHex = SearchValues.Create("0123456789abcdef");

    public static bool IsValid(NostrEvent value)
    {
        if (
            value.Id is null
            || value.Sig is null
            || value.Pubkey.Length != Schnorr.PublicKeySize * 2
            || value.Pubkey.AsSpan().ContainsAnyExcept(LowerHex)
        )
            return false;
        var id = EventId.Compute(
            value.Pubkey,
            value.CreatedAt,
            value.Kind,
            value.Tags,
            value.Content
        );
        if (!string.Equals(id, value.Id, StringComparison.Ordinal))
            return false;
        Span<byte> signature = stackalloc byte[Schnorr.SignatureSize];
        Span<byte> message = stackalloc byte[Schnorr.MessageSize];
        Span<byte> publicKey = stackalloc byte[Schnorr.PublicKeySize];
        return Hex.TryDecode(value.Sig, signature)
            && Hex.TryDecode(id, message)
            && Hex.TryDecode(value.Pubkey, publicKey)
            && Schnorr.Verify(signature, message, publicKey);
    }
}
