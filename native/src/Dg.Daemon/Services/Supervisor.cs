namespace Dg.Daemon.Services;

/// <summary>The constants and pure rules of services/supervisor.ts.</summary>
public static class Supervisor
{
    public const long BackoffBaseMs = 1_000;
    public const long BackoffMaxMs = 60_000;
    public const long StableRunMs = 60_000;
    public const long LogCheckMs = 30_000;
    public const long MaxLogBytes = 5_000_000;
    public const int StdoutDrainGraceMs = 500;

    public static long ExponentialBackoffMs(int failures) =>
        (long)Math.Min(BackoffBaseMs * Math.Pow(2, failures - 1), BackoffMaxMs);

    public static int NextFailureCount(int failures, long ranMs) => ranMs >= StableRunMs ? 1 : failures + 1;
}
