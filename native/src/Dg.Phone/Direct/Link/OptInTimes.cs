namespace Dg.Phone.Direct.Link;

/// <summary>The time at which this listener saw each opt-in.</summary>
internal sealed class OptInTimes
{
    private readonly Dictionary<string, long> _since = new(StringComparer.Ordinal);

    public void Note(IReadOnlySet<string> optedIn, long now)
    {
        foreach (var npub in _since.Keys.Except(optedIn).ToArray())
            _since.Remove(npub);
        foreach (var npub in optedIn)
            _since.TryAdd(npub, now);
    }

    /// <summary>Also true for an npub that is not noted yet, because its opt-in is newer than each message that arrived.</summary>
    public bool IsEarlier(string npub, long createdAt) =>
        !_since.TryGetValue(npub, out var since) || createdAt < since;
}
