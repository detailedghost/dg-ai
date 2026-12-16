namespace Dg.Daemon.Http;

public sealed record AttachLimiter
{
    public const long WindowMs = 60_000;
    public const int Limit = 30;

    public static AttachLimiter Empty { get; } = new();

    public IReadOnlyList<KeyValuePair<string, long[]>> Hits { get; init; } = [];

    public (AttachLimiter Next, bool Allowed) Allow(string key, long nowMs)
    {
        var cutoff = nowMs - WindowMs;
        var kept = new List<KeyValuePair<string, long[]>>(Hits.Count + 1);
        long[] mine = [];
        var at = -1;
        foreach (var (name, times) in Hits)
        {
            var recent = Array.FindAll(times, time => time > cutoff);
            if (recent.Length == 0)
                continue;
            if (name == key)
            {
                mine = recent;
                at = kept.Count;
            }
            kept.Add(new KeyValuePair<string, long[]>(name, recent));
        }
        if (mine.Length >= Limit)
            return (new AttachLimiter { Hits = kept }, false);
        long[] grown = [.. mine, nowMs];
        if (at >= 0)
            kept[at] = new KeyValuePair<string, long[]>(key, grown);
        else
            kept.Add(new KeyValuePair<string, long[]>(key, grown));
        return (new AttachLimiter { Hits = kept }, true);
    }

    public override string ToString() => $"AttachLimiter {{ Keys = {Hits.Count} }}";
}
