namespace Dg.Phone.Nostr;

public readonly record struct RumorDraft(
    int Kind,
    string Content,
    IReadOnlyList<IReadOnlyList<string>> Tags
);
