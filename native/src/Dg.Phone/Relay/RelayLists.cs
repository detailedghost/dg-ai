namespace Dg.Phone.Relay;

internal static class RelayLists
{
    public static bool Contains(IReadOnlyList<string> relays, string relay)
    {
        for (var i = 0; i < relays.Count; i++)
        {
            if (string.Equals(relays[i], relay, StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    public static bool Same(IReadOnlyList<string> left, IReadOnlyList<string> right)
    {
        if (left.Count != right.Count)
            return false;
        for (var i = 0; i < left.Count; i++)
        {
            if (!string.Equals(left[i], right[i], StringComparison.Ordinal))
                return false;
        }
        return true;
    }
}
