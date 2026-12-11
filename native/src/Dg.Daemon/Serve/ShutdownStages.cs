using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Serve;

public static class ShutdownStages
{
    public static ShutdownStage First => ShutdownStage.StopIdleController;

    public static IReadOnlyList<IDaemonEffect> EffectsFor(ShutdownStage stage, DaemonState state) =>
        stage switch
        {
            ShutdownStage.RemoveActiveDaemon => [new RemoveActiveDaemon(state.Identity.InstanceId)],
            ShutdownStage.RemovePidFile => [new RemoveOwnPidFile(state.Identity.InstanceId)],
            ShutdownStage.CloseStores => [new CloseStores()],
            ShutdownStage.Exit => [new ExitProcess(0)],
            _ => [],
        };
}
