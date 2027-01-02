using Dg.Daemon.Errors;
using Dg.Daemon.Gate;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Serve;

public static class ServeReducer
{
    public static bool Handles(IDaemonMessage message) =>
        message
            is Started
                or ShutdownRequested
                or ShutdownStageDone
                or EffectFailed { Effect: RemoveActiveDaemon or WriteActiveDaemon or RemoveOwnPidFile or CloseStores };

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            Started => new ReduceResult(
                state,
                [
                    new WriteLog(
                        DaemonLogLevel.Info,
                        $"dg daemon listening on 127.0.0.1:{state.Identity.Port} (instance {state.Identity.InstanceId})"
                    ),
                    new WriteActiveDaemon(RecordOf(state.Identity)),
                ]
            ),
            ShutdownRequested requested => Stop(state, requested),
            ShutdownStageDone done => Leave(state, done.Stage),
            EffectFailed { Effect: WriteActiveDaemon } => ClaimFailed(state),
            EffectFailed { Effect: RemoveActiveDaemon } => Leave(state, ShutdownStage.RemoveActiveDaemon),
            EffectFailed { Effect: RemoveOwnPidFile } => Leave(state, ShutdownStage.RemovePidFile),
            EffectFailed { Effect: CloseStores } => Leave(state, ShutdownStage.CloseStores),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Stop(DaemonState state, ShutdownRequested requested)
    {
        if (state.Shutdown.Stage is not null)
            return Unchanged(state);
        var entered = Enter(state, ShutdownStages.First);
        if (requested.Signal == ShutdownRequested.HostFailed)
            return entered;
        List<IDaemonEffect> effects = [new ForgetRun()];
        effects.AddRange(entered.Effects);
        return entered with { Effects = effects };
    }

    private static ActiveDaemonRecord RecordOf(DaemonIdentity identity) =>
        new(identity.Pid, identity.Port, identity.InstanceId, identity.Home, identity.StateDir, DaemonBuild.PackageVersion);

    private static ReduceResult ClaimFailed(DaemonState state)
    {
        var shutdown = state.Shutdown.Stage is null ? Enter(state, ShutdownStages.First) : Unchanged(state);
        return shutdown with { Effects = [new FailServe(DaemonExitCodes.GeneralFailure), .. shutdown.Effects] };
    }

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Leave(DaemonState state, ShutdownStage done) =>
        state.Shutdown.Stage == done && done != ShutdownStage.Exit && !AwaitsSends(state, done)
            ? Enter(state, done + 1)
            : Unchanged(state);

    private static bool AwaitsSends(DaemonState state, ShutdownStage done) =>
        done == ShutdownStage.CloseSessions && state.Sockets.Awaited.Count > 0;

    private static ReduceResult Enter(DaemonState state, ShutdownStage from)
    {
        for (var stage = from; stage <= ShutdownStage.Exit; stage++)
        {
            var effects = ShutdownStages.EffectsFor(stage, state);
            if (effects.Count > 0)
                return new ReduceResult(state with { Shutdown = new ShutdownState(stage) }, effects);
        }
        return Unchanged(state);
    }
}
