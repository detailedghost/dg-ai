using Dg.Phone.Nostr;

namespace Dg.Phone.Send;

internal readonly record struct SendRoute(string? Ext, string? FromExt);

internal static class WrapDrafts
{
    public static RumorDraft Chat(string text, SendRoute route) =>
        new(NostrKinds.Chat, text, RouteTags(route));

    public static RumorDraft Room(
        string text,
        IReadOnlyList<string> otherPubs,
        string subject,
        string fallbackSubject,
        string? fromExt
    )
    {
        var pubs = otherPubs.Distinct(StringComparer.Ordinal).Order(StringComparer.Ordinal).ToList();
        List<IReadOnlyList<string>> tags = [.. pubs.Select(pub => (IReadOnlyList<string>)["p", pub])];
        if (subject.Length > 0)
            tags.Add(["subject", subject]);
        else if (pubs.Count == 1 && fallbackSubject.Length > 0)
            tags.Add(["subject", fallbackSubject]);
        tags.AddRange(RouteTags(new SendRoute(null, fromExt)));
        return new RumorDraft(NostrKinds.Chat, text, tags);
    }

    public static List<IReadOnlyList<string>> RouteTags(SendRoute route)
    {
        List<IReadOnlyList<string>> tags = [];
        if (!string.IsNullOrEmpty(route.Ext))
            tags.Add([NostrTags.Ext, route.Ext]);
        if (!string.IsNullOrEmpty(route.FromExt))
            tags.Add([NostrTags.FromExt, route.FromExt]);
        return tags;
    }
}
