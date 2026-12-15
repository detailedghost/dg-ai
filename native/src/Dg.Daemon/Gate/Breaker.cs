namespace Dg.Daemon.Gate;

public sealed record BreakerFile(string Version, IReadOnlyList<long> Starts, bool Open)
{
    public static BreakerFile Empty(string version) => new(version, [], false);
}

public sealed record BreakerDecision(bool Refused, BreakerFile File);

/// <summary>The native start breaker: 3 starts inside 10 minutes open a latch that sends serve to dg-core.</summary>
public static class Breaker
{
    public const long WindowMs = 600_000;
    public const int Limit = 3;

    public const string Line =
        "dg daemon: the native daemon failed to start 3 times in 10 minutes; running the Bun daemon. Set DG_DAEMON_NATIVE=1 to try again.";

    public static BreakerDecision Evaluate(BreakerFile? file, long nowMs, string version, bool force)
    {
        ArgumentNullException.ThrowIfNull(version);
        var current = file is null || force || file.Version != version ? BreakerFile.Empty(version) : file;
        if (current.Open)
            return new BreakerDecision(true, current);
        var recent = new List<long>(current.Starts.Count + 1);
        foreach (var start in current.Starts)
        {
            if (start <= nowMs && nowMs - start < WindowMs)
                recent.Add(start);
        }
        if (recent.Count >= Limit)
            return new BreakerDecision(true, current with { Open = true });
        recent.Add(nowMs);
        return new BreakerDecision(false, current with { Starts = recent, Open = recent.Count >= Limit });
    }

    public static BreakerFile Forget(BreakerFile file, long startMs)
    {
        ArgumentNullException.ThrowIfNull(file);
        var index = -1;
        for (var i = file.Starts.Count - 1; i >= 0 && index < 0; i--)
        {
            if (file.Starts[i] == startMs)
                index = i;
        }
        if (index < 0)
            return file;
        List<long> kept = [.. file.Starts];
        kept.RemoveAt(index);
        return file with { Starts = kept, Open = false };
    }
}
