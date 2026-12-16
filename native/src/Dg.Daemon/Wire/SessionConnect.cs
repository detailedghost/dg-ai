using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record AttachRequest(string? SessionId, string Intent);

public sealed record AttachDecision(string Action, int Status, string Message, IReadOnlyList<string> SessionIds);

public sealed record LocalAttachCandidate(string SessionId, string Role, string? Presence, string State);

public static class SessionConnect
{
    public const string AttachPath = "/attach";
    public const string CodePath = "/chat/code";
    public const string ExchangePath = "/chat/exchange";
    public const string SessionsClearPath = "/sessions/clear";
    public const string SessionsLocalPath = "/sessions/local";

    private const string ChooseOne = "Choose a session to attach.";
    private static readonly string[] Intents = ["attach"];

    public static WireResult<AttachRequest> ValidateAttachRequest(JsValue? value)
    {
        if (WireCheck.Record(value, "attach request") is { } recordError)
            return WireResult<AttachRequest>.Fail(recordError);
        var intent = WireCheck.Get(value!, "intent");
        if (intent is not null && WireCheck.OneOf(intent, "attach request.intent", Intents) is { } intentError)
            return WireResult<AttachRequest>.Fail(intentError);
        if (WireCheck.Get(value!, "code") is not null || WireCheck.Get(value!, "all") is not null)
            return WireResult<AttachRequest>.Fail("attach request takes only a sessionId");
        var sessionId = WireCheck.Get(value!, "sessionId");
        if (
            sessionId is not null
            && WireCheck.Text(sessionId, "attach request.sessionId", nonEmpty: true) is { } sessionError
        )
            return WireResult<AttachRequest>.Fail(sessionError);
        return WireResult<AttachRequest>.Ok(new AttachRequest(sessionId?.AsString(), "attach"));
    }

    public static AttachDecision DecideLocalAttach(
        string? sessionId,
        string? callerSessionId,
        IReadOnlyList<LocalAttachCandidate> registry
    )
    {
        ArgumentNullException.ThrowIfNull(registry);
        if (sessionId is null)
            return new AttachDecision("reject", 400, ChooseOne, []);
        foreach (var candidate in registry)
        {
            if (
                candidate.SessionId == sessionId
                && candidate.SessionId != callerSessionId
                && candidate.State == "active"
                && candidate.Role == "agent"
                && candidate.Presence == "cli"
            )
                return new AttachDecision("return", 0, string.Empty, [candidate.SessionId]);
        }
        return new AttachDecision("reject", 404, "That session is not active.", []);
    }
}
