using Dg.Daemon.Jobs;
using Dg.Daemon.Runtime;
using Dg.Daemon.Services;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Serve;

public static class ShutdownStages
{
    public static ShutdownStage First => ShutdownStage.StopIdleController;

    public static IReadOnlyList<IDaemonEffect> EffectsFor(ShutdownStage stage, DaemonState state) =>
        stage switch
        {
            ShutdownStage.StopIdleController when state.Sessions.IdleDueAt is not null =>
                [new CancelTimer(SessionsReducer.IdleKey), new Raise(new ShutdownStageDone(stage))],
            ShutdownStage.StopJobs when state.Jobs.TickArmed || !state.Jobs.Runs.IsEmpty => [new Raise(new StopAllJobs())],
            ShutdownStage.StopServices when state.Services.RunningCount > 0 => [new Raise(new StopAllServices())],
            ShutdownStage.ClearTimers when state.Sessions.SweepArmed =>
                [new CancelTimer(SessionsReducer.SweepKey), new Raise(new ShutdownStageDone(stage))],
            ShutdownStage.CloseSessions when state.Sessions.ActiveCount > 0 =>
                [new Raise(new CloseAllSessions(CloseReason.DaemonShutdown))],
            ShutdownStage.CloseSessions when state.Sockets.Awaited.Count > 0 =>
                [new Raise(new ShutdownStageDone(stage))],
            ShutdownStage.RemoveActiveDaemon => [new RemoveActiveDaemon(state.Identity.InstanceId)],
            ShutdownStage.RemovePidFile => [new RemoveOwnPidFile(state.Identity.InstanceId)],
            ShutdownStage.CloseStores => [new CloseStores()],
            ShutdownStage.Exit => [new ExitProcess(0)],
            _ => [],
        };
}
