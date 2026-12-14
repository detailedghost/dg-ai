using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;

namespace Dg.Daemon.Assets;

public static class AssetReducer
{
    public static bool Handles(IDaemonMessage message) =>
        message
            is Started
                or SessionClosed
                or AssetStored
                or AssetStoreFailed
                or AssetResolved
                or AssetDeleted
                or AssetDirectoryAnswered
                or EffectFailed { Effect: StoreAsset or ServeAsset or DeleteAsset };

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            Started => new(state, [new SweepStagedAssets(facts.Now)]),
            SessionClosed { Reason: CloseReason.DaemonShutdown } => new(state, []),
            SessionClosed closed => new(state, [new PruneSessionAssets(closed.SessionId, facts.Now)]),
            AssetStored stored => new(
                state,
                [new Raise(new ActivityNoted()), Answer(stored.RequestId, DaemonResponse.Json($$"""{"assetId":"{{stored.AssetId}}"}"""))]
            ),
            AssetStoreFailed { TooLarge: true } failed => new(state, [Answer(failed.RequestId, HttpAnswers.Refuse(413, AssetRoutes.TooLargeText))]),
            AssetStoreFailed failed => new(
                state,
                [
                    new WriteLog(DaemonLogLevel.Error, $"asset upload failed: {failed.ErrorName}"),
                    Answer(failed.RequestId, HttpAnswers.Refuse(500, AssetRoutes.RegisterFailedText)),
                ]
            ),
            AssetResolved resolved => new(state, [Answer(resolved.RequestId, AssetRoutes.Served(resolved))]),
            AssetDeleted { Ok: true } deleted => new(
                state,
                [new Raise(new ActivityNoted()), Answer(deleted.RequestId, HttpAnswers.NoContent with { NoSniff = true })]
            ),
            AssetDeleted deleted => new(state, [Answer(deleted.RequestId, AssetRoutes.InvalidId)]),
            AssetDirectoryAnswered answered => new(
                state,
                [
                    new SendFrame(
                        answered.SocketId,
                        answered.Value is { } value
                            ? SocketFrames.ConfigValue(answered.SessionId, AssetDirectory.ConfigKey, value)
                            : SocketFrames.ConfigError(answered.SessionId, AssetDirectory.ConfigKey, answered.Error ?? "")
                    ),
                ]
            ),
            EffectFailed { Effect: StoreAsset store } => new(state, [Answer(store.RequestId, HttpAnswers.Refuse(500, AssetRoutes.RegisterFailedText))]),
            EffectFailed { Effect: ServeAsset serve } => new(state, [Answer(serve.RequestId, AssetRoutes.Failure(AssetServeStatus.Corrupt))]),
            EffectFailed { Effect: DeleteAsset delete } => new(state, [Answer(delete.RequestId, AssetRoutes.InvalidId)]),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static Respond Answer(long requestId, DaemonResponse response) => new(requestId, response);
}
