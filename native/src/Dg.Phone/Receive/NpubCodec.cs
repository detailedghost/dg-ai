using Dg.Phone.Crypto;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

internal static class NpubCodec
{
    public static string FromHex(string pubkey) => Nip19.EncodeNpub(Convert.FromHexString(pubkey));

    public static string? TryFromHex(string pubkey) =>
        HandleRules.IsHex64(pubkey) ? FromHex(pubkey) : null;

    public static string ToHex(string npub) => PhoneStore.PubkeyHex(npub);

    public static bool IsNpub(string value) => Canonical(value) is not null;

    public static string? Canonical(string value)
    {
        try
        {
            return Nip19.EncodeNpub(Nip19.DecodeNpub(value));
        }
        catch (NostrCryptoException)
        {
            return null;
        }
    }
}
