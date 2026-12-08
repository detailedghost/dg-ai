namespace Dg.Phone.Nostr;

public enum UnwrapRejection
{
    None,
    NoMatchingKey,
    WrapKind,
    WrapDecrypt,
    SealMalformed,
    SealKind,
    SealSignature,
    SealDecrypt,
    RumorMalformed,
    RumorPubkey,
    NotPresenceBeat,
}

public static class UnwrapRejectionNames
{
    public static string ToName(this UnwrapRejection rejection) =>
        rejection switch
        {
            UnwrapRejection.None => "none",
            UnwrapRejection.NoMatchingKey => "no-matching-key",
            UnwrapRejection.WrapKind => "wrap-kind",
            UnwrapRejection.WrapDecrypt => "wrap-decrypt",
            UnwrapRejection.SealMalformed => "seal-malformed",
            UnwrapRejection.SealKind => "seal-kind",
            UnwrapRejection.SealSignature => "seal-signature",
            UnwrapRejection.SealDecrypt => "seal-decrypt",
            UnwrapRejection.RumorMalformed => "rumor-malformed",
            UnwrapRejection.RumorPubkey => "rumor-pubkey",
            UnwrapRejection.NotPresenceBeat => "not-presence-beat",
            _ => throw new ArgumentOutOfRangeException(nameof(rejection)),
        };
}
