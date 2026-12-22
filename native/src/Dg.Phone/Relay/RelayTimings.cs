namespace Dg.Phone.Relay;

internal static class RelayTimings
{
    public const double ReconnectJitter = 0.25;
    public const int OutboundCapacity = 256;

    public static readonly TimeSpan Connect = TimeSpan.FromSeconds(3);
    public static readonly TimeSpan ReconnectDial = TimeSpan.FromSeconds(15);
    public static readonly TimeSpan PingEvery = TimeSpan.FromSeconds(29);
    public static readonly TimeSpan PingWithin = TimeSpan.FromSeconds(20);
    public static readonly TimeSpan Idle = TimeSpan.FromSeconds(20);
    public static readonly TimeSpan KeepAlive = TimeSpan.FromSeconds(25);

    public static readonly TimeSpan[] Backoff =
    [
        TimeSpan.FromSeconds(10),
        TimeSpan.FromSeconds(10),
        TimeSpan.FromSeconds(10),
        TimeSpan.FromSeconds(20),
        TimeSpan.FromSeconds(20),
        TimeSpan.FromSeconds(30),
        TimeSpan.FromSeconds(60),
    ];

    public static TimeSpan DialTimeoutFor(TimeSpan maxWait) =>
        Connect < maxWait
            ? TimeSpan.FromMilliseconds(
                Math.Max(maxWait.TotalMilliseconds * 0.8, maxWait.TotalMilliseconds - 1000)
            )
            : Connect;

    public static TimeSpan BackoffDelay(int attempt, double unit) =>
        ApplyJitter(Backoff[Math.Clamp(attempt, 0, Backoff.Length - 1)], unit);

    public static TimeSpan ApplyJitter(
        TimeSpan delay,
        double unit,
        double fraction = ReconnectJitter
    )
    {
        var clamped = double.IsFinite(unit) ? Math.Clamp(unit, 0, 1) : 0.5;
        var scale = 1 + ((clamped * 2 - 1) * fraction);
        return TimeSpan.FromMilliseconds(Math.Max(0, delay.TotalMilliseconds * scale));
    }
}
