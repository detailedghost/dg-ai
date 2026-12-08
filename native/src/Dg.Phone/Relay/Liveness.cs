namespace Dg.Phone.Relay;

public sealed record LivenessOptions
{
    public long MinMs { get; init; } = 2 * 60 * 1000;

    public long MaxMs { get; init; } = 5 * 60 * 1000;

    public long ConfirmMs { get; init; } = RelayPublisher.DefaultConfirmMs;

    public long WaitMs { get; init; } = 3_000;

    public Func<double> Random { get; init; } = System.Random.Shared.NextDouble;
}

public static class Liveness
{
    private const long PollMs = 10;

    public static long DelayMs(double random, long min, long max)
    {
        var unit = double.IsNaN(random) ? 0 : Math.Min(1, Math.Max(0, random));
        return min + (long)Math.Floor((unit * (max - min)) + 0.5);
    }

    public static async ValueTask<bool> WaitForIdAsync(
        Func<string, bool> has,
        string id,
        long waitMs,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(has);
        ArgumentNullException.ThrowIfNull(time);
        if (has(id))
            return true;
        if (waitMs <= 0)
            return false;
        var started = time.GetTimestamp();
        var step = TimeSpan.FromMilliseconds(Math.Min(PollMs, waitMs));
        do
        {
            await Task.Delay(step, time, cancellationToken);
            if (has(id))
                return true;
        } while (time.GetElapsedTime(started).TotalMilliseconds < waitMs);
        return false;
    }
}
