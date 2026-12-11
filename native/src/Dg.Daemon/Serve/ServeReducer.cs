using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Serve;

public static class ServeReducer
{
    public static bool Handles(IDaemonMessage message) =>
        message is Started or ShutdownRequested or ShutdownStageDone or EffectFailed { Effect: RemoveOwnPidFile or CloseStores };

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
                ]
            ),
            ShutdownRequested => state.Shutdown.Stage is null ? Enter(state, ShutdownStages.First) : Unchanged(state),
            ShutdownStageDone done => Leave(state, done.Stage),
            EffectFailed { Effect: RemoveOwnPidFile } => Leave(state, ShutdownStage.RemovePidFile),
            EffectFailed { Effect: CloseStores } => Leave(state, ShutdownStage.CloseStores),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Leave(DaemonState state, ShutdownStage done) =>
        state.Shutdown.Stage == done && done != ShutdownStage.Exit ? Enter(state, done + 1) : Unchanged(state);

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
