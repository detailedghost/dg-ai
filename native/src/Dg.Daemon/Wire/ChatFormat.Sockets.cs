using Dg.Core.Credentials;
using Dg.Daemon.Http;

namespace Dg.Daemon.Wire;

public static partial class ChatFormat
{
    public static long HistoryItemCost(long itemJsonBytes) => itemJsonBytes + 1;

    public static IReadOnlyList<T> FitHistoryPage<T>(IReadOnlyList<T> items, long overheadBytes, Func<T, long> itemJsonBytes)
    {
        ArgumentNullException.ThrowIfNull(items);
        ArgumentNullException.ThrowIfNull(itemJsonBytes);
        var used = overheadBytes;
        var first = items.Count;
        for (var i = items.Count - 1; i >= 0; i--)
        {
            var cost = HistoryItemCost(itemJsonBytes(items[i]));
            if (used + cost > MaxPayloadBytes)
                break;
            used += cost;
            first = i;
        }
        var page = new List<T>(items.Count - first);
        for (var i = first; i < items.Count; i++)
            page.Add(items[i]);
        return page;
    }

    public static string? AuthorizeFrame(string type, string sessionId, Secret? token, Secret? capability)
    {
        ArgumentNullException.ThrowIfNull(type);
        ArgumentNullException.ThrowIfNull(sessionId);
        if (token is null)
            return $"chat frame \"{type}\" carries no token to authorize against";
        return capability is null || !TokenEquality.Equal(capability.Reveal(), token.Reveal())
            ? $"session {sessionId} is not authorized for this frame"
            : null;
    }
}
