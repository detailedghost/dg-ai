namespace Dg.Daemon.Serve;

public enum ShutdownStage
{
    StopIdleController,
    StopJobs,
    StopServices,
    ClearTimers,
    CloseSessions,
    RemoveActiveDaemon,
    RemovePidFile,
    CloseStores,
    Exit,
}

public sealed record ShutdownState(ShutdownStage? Stage)
{
    public static ShutdownState Running { get; } = new((ShutdownStage?)null);
}
