using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Relay;

public static class InboxFilters
{
    public static RelayFilter CatchUp(IReadOnlyList<string> pubs, long cursor, long now) =>
        new()
        {
            Kinds = [NostrKinds.GiftWrap],
            PTags = pubs,
            Since = SinceFor(cursor, now),
        };

    public static RelayFilter Live(IReadOnlyList<string> pubs, long cursor, long now) =>
        new()
        {
            Kinds = [NostrKinds.GiftWrap, NostrKinds.EphemeralGiftWrap],
            PTags = pubs,
            Since = SinceFor(cursor, now),
        };

    private static long SinceFor(long cursor, long now) =>
        RelaySince.Compute(cursor, now, PhoneDb.LookbackSeconds, PhoneDb.MessageTtlSeconds);
}
