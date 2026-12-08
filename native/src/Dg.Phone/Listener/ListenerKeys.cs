using Dg.Phone.Keys;
using Dg.Phone.Nostr;

namespace Dg.Phone.Listener;

internal static class ListenerKeys
{
    public static string Fingerprint(IReadOnlyList<KeyEntry> keys)
    {
        List<KeyPub> pubs = new(keys.Count);
        foreach (var key in keys)
            pubs.Add(new KeyPub(key.Id, key.Pub));
        return PidFile.Fingerprint(pubs);
    }

    public static IReadOnlyList<KeyEntry> MergeHeld(LoadedKeys loaded, IReadOnlyList<KeyEntry> held)
    {
        List<KeyEntry> merged = [.. loaded.Keys];
        foreach (var id in loaded.Unreadable)
        {
            foreach (var previous in held)
            {
                if (previous.Id == id)
                {
                    merged.Add(previous);
                    break;
                }
            }
        }
        return merged;
    }

    public static string Notice(
        IReadOnlyList<KeyEntry> previous,
        IReadOnlyList<KeyEntry> next,
        IReadOnlySet<string> previouslyUnreadable
    )
    {
        Dictionary<string, string> before = new(StringComparer.Ordinal);
        foreach (var key in previous)
            before[key.Id] = key.Pub;
        HashSet<string> nextIds = new(StringComparer.Ordinal);
        foreach (var key in next)
            nextIds.Add(key.Id);
        var removed = previous.Any(key => !nextIds.Contains(key.Id));
        var pubChanged = next.Any(key => before.TryGetValue(key.Id, out var pub) && pub != key.Pub);
        var added = next.Where(key => !before.ContainsKey(key.Id)).ToList();
        return !removed
            && !pubChanged
            && added.Count > 0
            && added.All(key => previouslyUnreadable.Contains(key.Id))
            ? "a key became readable"
            : "key changed";
    }
}
