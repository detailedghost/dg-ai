namespace Dg.Daemon.Jobs;

public static class DaemonIdle
{
    public static bool IsDaemonIdle(int activeSessions, int openConnections, int enabledJobs, int runningServices) =>
        activeSessions == 0 && openConnections == 0 && enabledJobs == 0 && runningServices == 0;
}
