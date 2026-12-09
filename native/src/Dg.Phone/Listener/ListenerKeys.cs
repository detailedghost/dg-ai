using Dg.Phone.Keys;
using Dg.Phone.Nostr;

namespace Dg.Phone.Listener;

internal static class ListenerKeys
{
    private const string KeyChanged = "key changed";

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
        Dictionary<string, string> before = new(previous.Count, StringComparer.Ordinal);
        foreach (var key in previous)
            before[key.Id] = key.Pub;
        HashSet<string> nextIds = new(next.Count, StringComparer.Ordinal);
        foreach (var key in next)
            nextIds.Add(key.Id);
        foreach (var key in previous)
        {
            if (!nextIds.Contains(key.Id))
                return KeyChanged;
        }
        var added = 0;
        foreach (var key in next)
        {
            if (before.TryGetValue(key.Id, out var pub))
            {
                if (pub != key.Pub)
                    return KeyChanged;
            }
            else if (previouslyUnreadable.Contains(key.Id))
                added++;
            else
                return KeyChanged;
        }
        return added > 0 ? "a key became readable" : KeyChanged;
    }
}
