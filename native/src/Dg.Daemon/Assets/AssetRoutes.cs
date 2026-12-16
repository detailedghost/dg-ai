using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Assets;

/// <summary>The head and body steps of POST, GET and DELETE on /assets, as in server/http.ts.</summary>
public static class AssetRoutes
{
    public const string TooLargeText = "refused: asset exceeds CHAT_MAX_ASSET_BYTES";
    public const string RegisterFailedText = "failed to register asset";
    private const string Prefix = ChatFormat.AssetsPath + "/";
    private const string FilenameHeader = CliWire.AssetFilenameHeader;

    public static ReduceResult Post(DaemonState state, long requestId, DaemonRequest head, HttpRoute route)
    {
        if (HostGuard.IsBrowserOrigin(head.Header("Origin")))
            return Answer(state, requestId, HttpAnswers.Refuse(400, "refused: /assets rejects a browser Origin"));
        if (HttpReducer.CliSessionOf(state.Sessions, head) is null)
            return Answer(state, requestId, HttpAnswers.Refuse(401, "refused: invalid or unknown session capability"));
        if (head.Header(FilenameHeader) is not { Length: > 0 } raw)
            return Answer(state, requestId, HttpAnswers.Refuse(400, $"refused: {FilenameHeader} is required"));
        if (JsUri.DecodeComponent(raw) is not { } filename)
            return Answer(state, requestId, HttpAnswers.Refuse(400, $"refused: {FilenameHeader} is not valid percent-encoding"));
        return AssetNames.IsFlatSegment(filename)
            ? HttpReducer.AwaitBody(state, requestId, route, head, route.BodyCap ?? ChatFormat.MaxAssetBytes, DaemonDb.AssetHeaderBytes)
            : Answer(state, requestId, HttpAnswers.Refuse(400, $"refused: {FilenameHeader} must be a plain basename"));
    }

    public static ReduceResult Body(DaemonState open, PendingRequest pending, HttpBodyRead read, MessageFacts facts)
    {
        if (read.TooLarge)
            return Answer(open, read.RequestId, HttpAnswers.Refuse(413, TooLargeText));
        var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var sessionId = pending.Head.Header(CliWire.SessionIdHeader)!;
        var filename = JsUri.DecodeComponent(pending.Head.Header(FilenameHeader)!)!;
        return new ReduceResult(
            open,
            [new StoreAsset(read.RequestId, sessionId, SessionIds.UuidFrom(random.IdBytes.Span), filename, read.Body, DaemonDb.AssetHeaderBytes, facts.Now)]
        );
    }

    public static ReduceResult Get(DaemonState state, long requestId, DaemonRequest head)
    {
        if (head.Header(CliWire.SessionIdHeader) is not { Length: > 0 } sessionId || head.SessionToken?.Reveal() is not { Length: > 0 } token)
            return Answer(state, requestId, HttpAnswers.Refuse(401, "refused: missing session credentials"));
        if (JsUri.DecodeComponent(head.Path[Prefix.Length..]) is not { } id)
            return Answer(state, requestId, HttpAnswers.Refuse(400, "refused: asset id is not valid percent-encoding"));
        if (state.Sessions.Get(sessionId) is not { } record || !TokenEquality.Equal(record.Token.Reveal(), token))
            return Answer(state, requestId, Failure(AssetServeStatus.Unauthorized));
        return new ReduceResult(state, [new ServeAsset(requestId, sessionId, id, record.State == SessionState.Active)]);
    }

    public static ReduceResult Delete(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        if (HttpReducer.CliSessionOf(state.Sessions, head) is not { } sessionId)
            return Answer(state, requestId, HttpAnswers.Refuse(401, "refused: invalid or unknown session capability"));
        return JsUri.DecodeComponent(head.Path[Prefix.Length..]) is { } id
            ? new ReduceResult(state, [new DeleteAsset(requestId, sessionId, id, facts.Now)])
            : Answer(state, requestId, InvalidId);
    }

    public static DaemonResponse InvalidId { get; } = HttpAnswers.Refuse(400, "refused: invalid asset id");

    public static DaemonResponse Served(AssetResolved resolved)
    {
        if (resolved.Status != AssetServeStatus.Ok)
            return Failure(resolved.Status);
        var filename = resolved.Filename ?? "";
        var type = AssetNames.ContentTypeOf(filename);
        return new DaemonResponse(200, type.ContentType, resolved.Bytes)
        {
            NoSniff = true,
            Headers = [new("Content-Disposition", AssetNames.Disposition(type, filename))],
        };
    }

    public static DaemonResponse Failure(AssetServeStatus status) =>
        status switch
        {
            AssetServeStatus.Unauthorized => HttpAnswers.Refuse(401, "refused: invalid session capability"),
            AssetServeStatus.SessionClosed => HttpAnswers.Refuse(404, "asset not found: session closed"),
            AssetServeStatus.Unknown => HttpAnswers.Refuse(404, "asset not found: unknown"),
            AssetServeStatus.Pruned => HttpAnswers.Refuse(404, "asset not found: pruned"),
            AssetServeStatus.MissingFile => HttpAnswers.Refuse(404, "asset not found: staged bytes are gone"),
            AssetServeStatus.UnsafePath => HttpAnswers.Refuse(500, "refused: asset path is unsafe"),
            AssetServeStatus.TooLarge => HttpAnswers.Refuse(500, "refused: staged asset exceeds the maximum size"),
            _ => HttpAnswers.Refuse(500, "refused: staged asset failed integrity checks"),
        };

    private static ReduceResult Answer(DaemonState state, long requestId, DaemonResponse response) =>
        new(state, [new Respond(requestId, response)]);
}
