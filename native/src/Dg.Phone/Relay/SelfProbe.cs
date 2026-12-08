using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public static class SelfProbe
{
    public static bool Matches(NostrEvent rumor, IReadOnlyList<KeyEntry> keys)
    {
        ArgumentNullException.ThrowIfNull(rumor);
        ArgumentNullException.ThrowIfNull(keys);
        if (!OwnsPubkey(rumor.Pubkey, keys))
            return false;
        for (var i = 0; i < rumor.Tags.Count; i++)
        {
            var tag = rumor.Tags[i];
            if (tag.Count > 1 && tag[0] == "t" && tag[1] == NostrTags.ProbeTopic)
                return true;
        }
        return false;
    }

    private static bool OwnsPubkey(string pubkey, IReadOnlyList<KeyEntry> keys)
    {
        for (var i = 0; i < keys.Count; i++)
        {
            if (string.Equals(keys[i].Pub, pubkey, StringComparison.Ordinal))
                return true;
        }
        return false;
    }
}
