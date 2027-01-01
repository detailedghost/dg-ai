using Dg.Phone.Crypto;
using Dg.Phone.Store;

namespace Dg.Phone.Read;

internal static class SelfNames
{
    public static Dictionary<string, string>? Load(PhoneDb db, out string? invalidKey)
    {
        invalidKey = null;
        var label = PhoneStore.ResolvedSelfName(db);
        Dictionary<string, string> names = new(StringComparer.Ordinal);
        foreach (var id in db.ListKeyIds())
        {
            if (db.GetKey(id) is not { Nsec: { } nsec })
                continue;
            try
            {
                names[Nip19.EncodeNpub(Schnorr.GetPublicKey(Nip19.DecodeNsec(nsec)))] = label;
            }
            catch (NostrCryptoException)
            {
                invalidKey = id;
                return null;
            }
        }
        return names;
    }
}
