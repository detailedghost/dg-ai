using System.Text.Json.Serialization.Metadata;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Credentials;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;

namespace Dg.Daemon.Settings;

/// <summary>The /settings routes: an owner code, a page token, and a list that a page can only add to.</summary>
internal static class SettingsRoutes
{
    public const string CodePath = "/settings/code";
    public const string PagePath = "/settings";

    private const long TokenTtlMs = 600_000;
    private const string LimitKey = "settings";

    public static bool Handles(IDaemonMessage message) => message is PhiSiteAdded or PhiSitesListed;

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            PhiSiteAdded { Error: { } error } refused => Answer(state, refused.RequestId, Error(400, error)),
            PhiSiteAdded added => Answer(state, added.RequestId, CredentialsReplies.Hardened(DaemonResponse.Empty(204))),
            PhiSitesListed { Read.Unreadable: true } broken => Answer(
                state,
                broken.RequestId,
                Error(500, "config.toml cannot be read. Next: run dg config doctor.")
            ),
            PhiSitesListed listed => Answer(
                state,
                listed.RequestId,
                Json(200, new SettingsDataBody(listed.Read.Sites), HttpJsonContext.Default.SettingsDataBody)
            ),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    public static ReduceResult Head(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        var origin = head.Header("Origin");
        var allowed = route.Id switch
        {
            RouteId.SettingsCode => origin is null,
            RouteId.SettingsData => (origin is null || Origin.IsLocalPageOrigin(origin, state.Identity.Port)) && head.Header("Sec-Fetch-Site") != "cross-site",
            _ => Origin.IsLocalPageOrigin(origin, state.Identity.Port),
        };
        if (!allowed)
            return Answer(state, requestId, Error(400, "refused"));
        return route.Id switch
        {
            RouteId.SettingsCode => Code(state, requestId, head, facts),
            RouteId.SettingsSession => Limit(state, facts, out var limited)
                ? HttpReducer.AwaitBody(limited, requestId, route, head, HttpRoutes.ExchangeBodyCap)
                : Answer(limited, requestId, Error(429, "too many requests")),
            _ when !HasToken(state, head, facts) => Answer(state, requestId, Error(401, "refused")),
            RouteId.SettingsData => new ReduceResult(state, [new ListPhiSites(requestId)]),
            _ => HttpReducer.AwaitBody(state, requestId, route, head, HttpRoutes.ExchangeBodyCap),
        };
    }

    public static ReduceResult Body(DaemonState open, PendingRequest pending, HttpBodyRead read, MessageFacts facts)
    {
        if (read.TooLarge)
            return Answer(open, pending.RequestId, Error(413, "body is too large"));
        if (!JsJson.TryParse(read.Body.Span, out var body) || body is null or { Kind: JsKind.Null })
            return Answer(open, pending.RequestId, Error(400, "invalid JSON body"));
        var session = pending.Route == nameof(RouteId.SettingsSession);
        var name = session ? "code" : "site";
        if (!body.TryGetProperty(name, out var value) || value is not { Kind: JsKind.String })
            return Answer(open, pending.RequestId, Error(400, $"body must carry a {name}"));
        if (session)
            return Session(open, pending.RequestId, value.AsString(), facts);
        return !HasToken(open, pending.Head, facts)
            ? Answer(open, pending.RequestId, Error(401, "refused"))
            : new ReduceResult(open, [new AddPhiSite(pending.RequestId, value.AsString())]);
    }

    private static ReduceResult Code(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        if (!Guards.HasOwnerCredential(head, facts))
            return Answer(state, requestId, Error(401, "refused"));
        if (!Limit(state, facts, out var limited, "settings-code"))
            return Answer(limited, requestId, Error(429, "too many requests"));
        var code = SessionIds.CodeFrom(RandomOf(facts).CodeBytes.Span);
        return Answer(
            limited with { Http = limited.Http with { SettingsCodes = limited.Http.SettingsCodes.Mint(code, LimitKey, facts.NowMs) } },
            requestId,
            HttpBodies.Code(code)
        );
    }

    private static ReduceResult Session(DaemonState open, long requestId, string code, MessageFacts facts)
    {
        var (codes, found) = open.Http.SettingsCodes.Redeem(code, facts.NowMs);
        var http = open.Http with { SettingsCodes = codes };
        if (found is null)
            return Answer(open with { Http = http }, requestId, Error(404, "no such code"));
        var token = SessionIds.TokenFrom(RandomOf(facts).TokenBytes.Span);
        return Answer(
            open with { Http = http with { SettingsTokens = http.SettingsTokens.Mint(token.Reveal(), LimitKey, facts.NowMs, TokenTtlMs) } },
            requestId,
            Json(200, new SettingsTokenBody(token), HttpJsonContext.Default.SettingsTokenBody)
        );
    }

    private static bool Limit(DaemonState state, MessageFacts facts, out DaemonState limited, string key = LimitKey)
    {
        var (limiter, allowed) = state.Http.ExchangeLimiter.Allow(key, facts.NowMs);
        limited = state with { Http = state.Http with { ExchangeLimiter = limiter } };
        return allowed;
    }

    private static bool HasToken(DaemonState state, DaemonRequest head, MessageFacts facts) =>
        Origin.BearerToken(head) is { } token && state.Http.SettingsTokens.Peek(token, facts.NowMs).Payload is not null;

    private static RandomBlock RandomOf(MessageFacts facts) =>
        facts.Random ?? throw new InvalidOperationException("the message carries no random block");

    private static DaemonResponse Error(int status, string text) => Json(status, new SettingsErrorBody(text), HttpJsonContext.Default.SettingsErrorBody);

    private static DaemonResponse Json<T>(int status, T body, JsonTypeInfo<T> info) => CredentialsReplies.Json(status, body, info);

    private static ReduceResult Answer(DaemonState state, long requestId, DaemonResponse response) => new(state, [new Respond(requestId, response)]);
}

public sealed record SettingsTokenBody(Secret Token);

public sealed record SettingsDataBody(IReadOnlyList<string> Sites);

public sealed record SettingsErrorBody(string Error);
