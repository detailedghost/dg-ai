namespace Dg.Phone.Receive;

public static class BeatRelays
{
    private static readonly HashSet<string> Allowed = new(StringComparer.Ordinal)
    {
        "relay.damus.io",
        "relay.primal.net",
    };

    private static readonly HashSet<string> Rejecting = new(StringComparer.Ordinal) { "nos.lol" };

    public static List<string> Of(IReadOnlyList<string> relays)
    {
        ArgumentNullException.ThrowIfNull(relays);
        List<string> allowed = [];
        foreach (var relay in relays)
        {
            if (Allowed.Contains(HostOf(relay)))
                allowed.Add(relay);
        }
        if (allowed.Count > 0)
            return allowed;
        foreach (var relay in relays)
        {
            if (!Rejecting.Contains(HostOf(relay)))
                allowed.Add(relay);
        }
        return allowed;
    }

    private static string HostOf(string url) =>
        Uri.TryCreate(url, UriKind.Absolute, out var uri) ? uri.Host.ToLowerInvariant() : "";
}
