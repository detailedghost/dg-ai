namespace Dg.Daemon.Dispatch;

public static class DispatchLimits
{
    public const int MaxTimeoutMs = 30_000;
    public const int MaxOutputBytes = 262_144;
    public const int MaxConcurrentDaemonWide = 8;
    public const int KillGraceMs = 500;
    public const string SchedulerSessionId = "__scheduler__";
}
