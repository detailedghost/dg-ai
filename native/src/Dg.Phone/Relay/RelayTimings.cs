namespace Dg.Phone.Relay;

internal static class RelayTimings
{
    public static readonly TimeSpan Connect = TimeSpan.FromSeconds(3);
    public static readonly TimeSpan ReconnectDial = TimeSpan.FromSeconds(15);
    public static readonly TimeSpan PingEvery = TimeSpan.FromSeconds(29);
    public static readonly TimeSpan PingWithin = TimeSpan.FromSeconds(20);
    public static readonly TimeSpan Idle = TimeSpan.FromSeconds(20);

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
}
