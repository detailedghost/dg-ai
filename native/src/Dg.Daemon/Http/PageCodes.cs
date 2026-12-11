using System.Text;

namespace Dg.Daemon.Http;

public sealed record PageCodeEntry(string Code, string Payload, long ExpiresAt)
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("ExpiresAt = ").Append(ExpiresAt);
        return true;
    }
}

public sealed record PageCodes
{
    public const long DefaultTtlMs = 60_000;
    public const int DefaultMax = 16;
    public const long SecretIntentTtlMs = 120_000;

    public static PageCodes Empty { get; } = new();

    public IReadOnlyList<PageCodeEntry> Entries { get; init; } = [];

    public PageCodes Mint(string code, string payload, long nowMs, long ttlMs = DefaultTtlMs, int max = DefaultMax)
    {
        var entries = new List<PageCodeEntry>(Entries.Count + 1);
        var replaced = false;
        foreach (var entry in Entries)
        {
            if (entry.Code == code)
            {
                entries.Add(new PageCodeEntry(code, payload, nowMs + ttlMs));
                replaced = true;
            }
            else
                entries.Add(entry);
        }
        if (!replaced)
            entries.Add(new PageCodeEntry(code, payload, nowMs + ttlMs));
        return new PageCodes { Entries = Prune(entries, nowMs, max) };
    }

    public (PageCodes Next, string? Payload) Peek(string code, long nowMs)
    {
        var next = new PageCodes { Entries = Prune([.. Entries], nowMs, DefaultMax) };
        return (next, next.Find(code)?.Payload);
    }

    public (PageCodes Next, string? Payload) Redeem(string code, long nowMs)
    {
        var pruned = Prune([.. Entries], nowMs, DefaultMax);
        PageCodeEntry? found = null;
        var kept = new List<PageCodeEntry>(pruned.Count);
        foreach (var entry in pruned)
        {
            if (entry.Code == code)
                found = entry;
            else
                kept.Add(entry);
        }
        return (new PageCodes { Entries = kept }, found?.Payload);
    }

    private PageCodeEntry? Find(string code)
    {
        foreach (var entry in Entries)
        {
            if (entry.Code == code)
                return entry;
        }
        return null;
    }

    private static List<PageCodeEntry> Prune(List<PageCodeEntry> entries, long nowMs, int max)
    {
        entries.RemoveAll(entry => entry.ExpiresAt <= nowMs);
        if (entries.Count > max)
            entries.RemoveRange(0, entries.Count - max);
        return entries;
    }
}
