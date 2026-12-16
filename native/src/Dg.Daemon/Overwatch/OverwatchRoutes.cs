using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Overwatch;

/// <summary>handleOverwatchRoute: GET /overwatch and POST /overwatch/action, each answer with Cache-Control: no-store.</summary>
public static class OverwatchRoutes
{
    public const string BoardPath = "/overwatch";
    public const string ActionPath = "/overwatch/action";

    public static DaemonResponse OkAnswer { get; } = DaemonResponse.Json(OverwatchFrames.Ok()) with { Headers = HttpAnswers.NoStoreHeader };

    private static DaemonResponse NotFound { get; } = HttpAnswers.NoStore(404, "not found");

    public static ReduceResult Head(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        ArgumentNullException.ThrowIfNull(state);
        ArgumentNullException.ThrowIfNull(head);
        ArgumentNullException.ThrowIfNull(route);
        if (Guards.RequireLocalOrPinnedOrigin(head, facts, state.Identity.Port, state.Sessions) is { } refusal)
            return Answer(state, requestId, refusal with { Headers = [.. refusal.Headers, .. HttpAnswers.NoStoreHeader] });
        if (head.Path == BoardPath && head.Method == "GET")
            return OverwatchReducer.Read(state, new HttpBoard(requestId), facts.Now);
        if (head.Path != ActionPath || head.Method != "POST")
            return Answer(state, requestId, NotFound);
        return HttpReducer.AwaitBody(state, requestId, route, head, HttpRoutes.JsonBodyCap);
    }

    public static ReduceResult Body(DaemonState state, PendingRequest pending, HttpBodyRead read, MessageFacts facts)
    {
        ArgumentNullException.ThrowIfNull(pending);
        ArgumentNullException.ThrowIfNull(read);
        if (!JsJson.TryParse(read.Body.Span, out var parsed))
            return Answer(state, pending.RequestId, HttpAnswers.NoStore(400, "invalid JSON body"));
        var action = ChatFormat.ValidateOverwatchAction(parsed);
        if (!action.IsOk)
            return Answer(state, pending.RequestId, HttpAnswers.NoStore(400, action.Error!));
        var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var note = parsed!.TryGetProperty("note", out var value) && value is { Kind: JsKind.String } ? value.AsString() : null;
        var step = new HttpAction(
            pending.RequestId,
            parsed.TryGetProperty("chat", out var chat) ? chat!.AsString() : "",
            parsed.TryGetProperty("action", out var verb) ? verb!.AsString() : "",
            note,
            SessionIds.UuidFrom(random.IdBytes.Span),
            facts.Now
        );
        return OverwatchReducer.Read(state, step, facts.Now);
    }

    public static DaemonResponse BoardAnswer(OverwatchBoard board) => DaemonResponse.Json(OverwatchFrames.Board(board)) with { Headers = HttpAnswers.NoStoreHeader };

    internal static ReduceResult Act(DaemonState state, HttpAction action, OverwatchBoard board)
    {
        if (OverwatchBoards.Find(board, action.Chat) is not { Publisher.Length: > 0 } lane)
            return Answer(state, action.RequestId, HttpAnswers.NoStore(404, "no such overwatch lane"));
        return new ReduceResult(
            state with { Overwatch = state.Overwatch with { Step = new HttpActionQueued(action.RequestId) } },
            [
                new InsertAgentMessage(
                    ChatFormat.OverwatchSessionId,
                    OverwatchReducer.BoardSender,
                    lane.Publisher,
                    action.Id,
                    OverwatchFrames.Action(action.Chat, action.Action, action.Note),
                    action.Now
                ),
            ]
        );
    }

    private static ReduceResult Answer(DaemonState state, long requestId, DaemonResponse response) => new(state, [new Respond(requestId, response)]);
}
