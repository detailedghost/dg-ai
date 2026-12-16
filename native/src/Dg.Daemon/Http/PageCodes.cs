using System.Text;

namespace Dg.Daemon.Http;

public sealed record PageCodeEntry<T>(string Code, T Payload, long ExpiresAt)
    where T : class
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("ExpiresAt = ").Append(ExpiresAt);
        return true;
    }
}

public static class PageCodes
{
    public const long DefaultTtlMs = 60_000;
    public const int DefaultMax = 16;
    public const long SecretIntentTtlMs = 120_000;

    public static PageCodes<string> Empty => PageCodes<string>.Empty;
}

public sealed record PageCodes<T>
    where T : class
{
    public static PageCodes<T> Empty { get; } = new();

    public IReadOnlyList<PageCodeEntry<T>> Entries { get; init; } = [];

    public PageCodes<T> Mint(string code, T payload, long nowMs, long ttlMs = PageCodes.DefaultTtlMs, int max = PageCodes.DefaultMax)
    {
        var entries = new List<PageCodeEntry<T>>(Entries.Count + 1);
        var replaced = false;
        foreach (var entry in Entries)
        {
            if (entry.Code == code)
            {
                entries.Add(new PageCodeEntry<T>(code, payload, nowMs + ttlMs));
                replaced = true;
            }
            else
                entries.Add(entry);
        }
        if (!replaced)
            entries.Add(new PageCodeEntry<T>(code, payload, nowMs + ttlMs));
        return new PageCodes<T> { Entries = Prune(entries, nowMs, max) };
    }

    public (PageCodes<T> Next, T? Payload) Peek(string code, long nowMs)
    {
        var next = new PageCodes<T> { Entries = Prune([.. Entries], nowMs, PageCodes.DefaultMax) };
        return (next, next.Find(code)?.Payload);
    }

    public (PageCodes<T> Next, T? Payload) Redeem(string code, long nowMs)
    {
        var pruned = Prune([.. Entries], nowMs, PageCodes.DefaultMax);
        PageCodeEntry<T>? found = null;
        var kept = new List<PageCodeEntry<T>>(pruned.Count);
        foreach (var entry in pruned)
        {
            if (entry.Code == code)
                found = entry;
            else
                kept.Add(entry);
        }
        return (new PageCodes<T> { Entries = kept }, found?.Payload);
    }

    private PageCodeEntry<T>? Find(string code)
    {
        foreach (var entry in Entries)
        {
            if (entry.Code == code)
                return entry;
        }
        return null;
    }

    private static List<PageCodeEntry<T>> Prune(List<PageCodeEntry<T>> entries, long nowMs, int max)
    {
        entries.RemoveAll(entry => entry.ExpiresAt <= nowMs);
        if (entries.Count > max)
            entries.RemoveRange(0, entries.Count - max);
        return entries;
    }
}
