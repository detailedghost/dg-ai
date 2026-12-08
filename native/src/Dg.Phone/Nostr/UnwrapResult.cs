namespace Dg.Phone.Nostr;

public readonly record struct UnwrapResult(
    UnwrapRejection Rejection,
    KeyEntry? Key = null,
    NostrEvent? Rumor = null
)
{
    public static UnwrapResult Opened(KeyEntry key, NostrEvent rumor) =>
        new(UnwrapRejection.None, key, rumor);

    public static UnwrapResult Rejected(UnwrapRejection rejection) => new(rejection);
}
