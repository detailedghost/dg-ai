namespace Dg.Daemon.Track;

/// <summary>Caps from ADR 0068 that the feed watcher uses.</summary>
public static class TrackLimits
{
    public const int MaxBodyBytes = 2 * 1024 * 1024;

    public const int ReadBufferBytes = 8192;

    public const int UnreachableAfter = 3;

    public const int MaxRedirects = 3;

    public const int MinIntervalSeconds = 300;

    public const int SeenCap = 2_000;

    public const int TitleCap = 500;

    public const int MetaCap = 200;

    public const int NameCap = 80;

    public const string UserAgent = "dg-track/1";

    public static readonly TimeSpan ConnectTimeout = TimeSpan.FromSeconds(10);

    public static readonly TimeSpan TotalTimeout = TimeSpan.FromSeconds(20);

    public static readonly TimeSpan LockWait = TimeSpan.FromSeconds(10);
}
