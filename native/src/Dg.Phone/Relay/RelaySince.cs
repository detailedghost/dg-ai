namespace Dg.Phone.Relay;

public static class RelaySince
{
    public const long MarginSeconds = 60 * 60;

    public static long Compute(
        long cursor,
        long now,
        long lookback,
        long ttl,
        long margin = MarginSeconds
    ) => Math.Max(0, Math.Max(cursor - lookback - margin, now - ttl));

    public static long ForReconnect(
        long lastEmitted,
        long now,
        long? originalSince,
        long lookback,
        long ttl,
        long margin = MarginSeconds
    )
    {
        var since = Compute(Math.Min(now, Math.Max(0, lastEmitted)), now, lookback, ttl, margin);
        return originalSince is { } floor ? Math.Max(since, floor) : since;
    }
}
