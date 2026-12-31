using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Credentials;

/// <summary>GET and POST /secret-intake on the secret intent codes and their own limiter.</summary>
internal static class SecretIntake
{
    public const long BodyCap = 2L * CredentialsFormat.MaxValueBytes;

    private const string LimitKey = "secret-intake";
    private const string NameLimitKey = "secret-name";

    public static ReduceResult Get(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        var turn = new CredentialsTurn(state, facts);
        var origin = head.Header("Origin");
        if (
            (origin is not null && !Origin.IsLocalPageOrigin(origin, state.Identity.Port))
            || head.Header("Sec-Fetch-Site") == "cross-site"
        )
            turn.Respond(requestId, CredentialsReplies.Text(400, "refused"));
        else if (!Allow(turn, NameLimitKey))
            turn.Respond(requestId, CredentialsReplies.Text(429, "too many requests"));
        else if (Peek(turn, head.Header(CredentialsFormat.SecretCodeHeader) ?? "") is not { } intent)
            turn.Respond(requestId, CredentialsReplies.Text(404, "no such code"));
        else
            turn.Respond(requestId, CredentialsReplies.Json(200, new SecretNameBody(intent.Name), HttpJsonContext.Default.SecretNameBody));
        return turn.Done();
    }

    public static ReduceResult Head(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        var turn = new CredentialsTurn(state, facts);
        if (!Origin.IsLocalPageOrigin(head.Header("Origin"), state.Identity.Port))
            turn.Respond(requestId, CredentialsReplies.Text(400, "refused"));
        else if (!Allow(turn, LimitKey))
            turn.Respond(requestId, CredentialsReplies.Text(429, "too many requests"));
        else
        {
            turn.State = turn.State with { Http = turn.State.Http.With(new PendingRequest(requestId, nameof(RouteId.SecretIntakePost), BodyCap, head)) };
            turn.Effects.Add(new ReadBody(requestId, BodyCap));
        }
        return turn.Done();
    }

    public static ReduceResult Body(DaemonState open, PendingRequest pending, HttpBodyRead read, MessageFacts facts)
    {
        var turn = new CredentialsTurn(open, facts);
        var id = pending.RequestId;
        if (read.TooLarge || read.Body.Length > pending.Cap)
        {
            turn.Respond(id, CredentialsReplies.Text(413, "refused: body is too large"));
            return turn.Done();
        }
        if (!JsJson.TryParse(read.Body.Span, out var body) || body is null or { Kind: JsKind.Null })
        {
            turn.Respond(id, CredentialsReplies.Text(400, "invalid JSON body"));
            return turn.Done();
        }
        var code = body.TryGetProperty("code", out var codeValue) && codeValue is { Kind: JsKind.String } ? codeValue.AsString() : null;
        var value = body.TryGetProperty("value", out var valueValue) && valueValue is { Kind: JsKind.String } ? valueValue.AsString() : null;
        if (value is not null)
            turn.Effects.Add(new NoteSecret(new Secret(value)));
        if (code is not { Length: > 0 })
            turn.Respond(id, CredentialsReplies.Text(400, "refused: body must carry a code"));
        else if (value is null || !CredentialsFormat.IsValue(value))
            turn.Respond(id, CredentialsReplies.Text(400, "refused: the value is empty or too large"));
        else if (Peek(turn, code) is not { } intent)
            turn.Respond(id, CredentialsReplies.Text(404, "no such code"));
        else
            turn.Ask(
                ticket => new IntakeWait(ticket, id, code),
                ticket => new SetCredential(intent.Name, new Secret(value), intent.Meta, facts.Now) { Ticket = ticket }
            );
        return turn.Done();
    }

    public static void Resume(CredentialsTurn turn, IntakeWait wait, ICredentialsResult? result)
    {
        if (result is not CredentialsAcked)
        {
            turn.Respond(wait.RequestId, CredentialsReplies.Text(500, "credential storage failed"));
            return;
        }
        var credentials = turn.State.Credentials;
        var (intents, _) = credentials.Intents.Redeem(wait.Code, turn.Facts.NowMs);
        turn.State = turn.State with { Credentials = credentials with { Intents = intents } };
        turn.Respond(wait.RequestId, CredentialsReplies.Hardened(DaemonResponse.Empty(204)));
    }

    private static bool Allow(CredentialsTurn turn, string key)
    {
        var credentials = turn.State.Credentials;
        var (limiter, allowed) = credentials.IntakeLimiter.Allow(key, turn.Facts.NowMs);
        turn.State = turn.State with { Credentials = credentials with { IntakeLimiter = limiter } };
        return allowed;
    }

    private static SecretIntent? Peek(CredentialsTurn turn, string code)
    {
        var credentials = turn.State.Credentials;
        var (intents, intent) = credentials.Intents.Peek(code, turn.Facts.NowMs);
        turn.State = turn.State with { Credentials = credentials with { Intents = intents } };
        return intent;
    }
}
