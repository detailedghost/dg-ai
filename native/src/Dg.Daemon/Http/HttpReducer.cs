using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Assets;
using Dg.Daemon.Credentials;
using Dg.Daemon.Host;
using Dg.Daemon.Pages;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.Settings;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public static class HttpReducer
{
    private const string OwnerMintKey = "owner";
    private const string ExchangeKey = "exchange";

    public static bool Handles(IDaemonMessage message) =>
        message is HttpRequestReceived or HttpClientAborted or HttpBodyRead or UpgradePinned or StoreAcked { Effect: SaveSession } or EffectFailed;

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            HttpRequestReceived received => Route(state, received.RequestId, received.Head, facts, HttpRoutes.Table),
            HttpClientAborted aborted => Abandon(state, aborted.RequestId),
            HttpBodyRead read => BodyArrived(state, read, facts),
            UpgradePinned pinned => new ReduceResult(state, [UpgradeResponse(pinned.RequestId, pinned.CanUpgrade)]),
            EffectFailed { Effect: ReadBody failed } => Failed(state, failed.RequestId),
            EffectFailed { Effect: PinOriginForUpgrade failed } => new ReduceResult(
                state,
                [new Respond(failed.RequestId, DaemonResponse.InternalError)]
            ),
            StoreAcked { Effect: SaveSession save } => CliAttachSaved(state, save.Session.SessionId),
            EffectFailed { Effect: SaveSession save } => CliAttachFailed(state, save.Session.SessionId),
            EffectFailed => new ReduceResult(state, []),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    public static ReduceResult Route(
        DaemonState state,
        long requestId,
        DaemonRequest head,
        MessageFacts facts,
        IReadOnlyList<HttpRoute> table
    )
    {
        var route = HttpRoutes.Find(table, head);
        if (route is { BeforeHostGuard: true })
            return Answer(state, requestId, HealthAnswer(state.Identity, head));
        if (Guards.RequireLoopbackHost(head, state.Identity.Port) is { } hostRefusal)
            return Answer(state, requestId, hostRefusal);
        if (route is null)
            return Answer(state, requestId, HttpAnswers.NotFound);
        return route.Id switch
        {
            RouteId.Start => RouteStart(state, requestId, head, facts, route),
            RouteId.Attach => RouteAttach(state, requestId, head, facts, route),
            RouteId.ChatCode => RouteChatCode(state, requestId, head, facts, route),
            RouteId.ChatExchange => RouteExchange(state, requestId, head, facts, route),
            RouteId.SessionsClear => RouteClear(state, requestId, head, facts),
            RouteId.SessionsLocal => RouteLocal(state, requestId, head, facts),
            RouteId.WsUpgrade => RouteWs(state, requestId, head, facts),
            RouteId.CliUpgrade => CliGrant.Upgrade(state, requestId, head, facts) ?? RouteCli(state, requestId, head),
            RouteId.SecretIntakeGet => SecretIntake.Get(state, requestId, head, facts),
            RouteId.SecretIntakePost => SecretIntake.Head(state, requestId, head, facts),
            RouteId.ServiceApi => ServiceApi.Head(state, requestId, head, facts),
            RouteId.AssetUpload => AssetRoutes.Post(state, requestId, head, route),
            RouteId.AssetGet => AssetRoutes.Get(state, requestId, head),
            RouteId.AssetDelete => AssetRoutes.Delete(state, requestId, head, facts),
            RouteId.Jobs => Jobs.JobRoutes.Head(state, requestId, head, facts),
            RouteId.Overwatch => Dg.Daemon.Overwatch.OverwatchRoutes.Head(state, requestId, head, facts, route),
            RouteId.SettingsCode or RouteId.SettingsSession or RouteId.SettingsData or RouteId.SettingsSites =>
                SettingsRoutes.Head(state, requestId, head, facts, route),
            _ when route.BodyCap is { } cap => AwaitBody(state, requestId, route, head, cap),
            RouteId.Status => Answer(state, requestId, HttpBodies.Status(state.Identity, facts, state.Sessions.ActiveCount, ExtensionVersion(state, facts))),
            RouteId.Page => Answer(state, requestId, LocalPages.Answer(head.Path, state.Identity.Port) ?? HttpAnswers.NotFound),
            RouteId.Reserved => Answer(state, requestId, HttpAnswers.NotFound),
            _ => throw new InvalidOperationException($"route {route.Id} has no answer"),
        };
    }

    private static string? ExtensionVersion(DaemonState state, MessageFacts facts)
    {
        string? latest = null;
        foreach (var connection in state.Sockets.Connections)
        {
            if (Sockets.Fanout.IsExtensionPeer(connection, facts.PinnedOrigin) && !string.IsNullOrEmpty(connection.ExtensionVersion))
                latest = connection.ExtensionVersion;
        }
        return latest;
    }

    private static DaemonResponse HealthAnswer(DaemonIdentity identity, DaemonRequest head) =>
        !HostGuard.IsLoopbackHost(head.Header("Host"), identity.Port) || HostGuard.IsBrowserOrigin(head.Header("Origin"))
            ? HttpAnswers.NoContent
            : HttpBodies.Health(identity);

    private static ReduceResult Answer(DaemonState state, long requestId, DaemonResponse response) =>
        new(state, [new Respond(requestId, response)]);

    internal static ReduceResult AwaitBody(DaemonState state, long requestId, HttpRoute route, DaemonRequest head, long cap, int headroom = 0) =>
        new(
            state with { Http = state.Http.With(new PendingRequest(requestId, route.Id.ToString(), cap, head)) },
            [new ReadBody(requestId, cap, headroom)]
        );

    private static ReduceResult RouteStart(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        if (head.Header("Origin") is not null)
            return Answer(state, requestId, HttpAnswers.Refuse(400, "refused: /start accepts only local CLI callers"));
        if (Guards.RequireOwnerCredential(head, facts) is { } ownerRefusal)
            return Answer(state, requestId, ownerRefusal);
        var config = state.Sessions.Config;
        if (state.Sessions.ActiveCount >= config.MaxSessions)
            return Answer(
                state,
                requestId,
                DaemonResponse.Text(429, $"refused: daemon already holds the maximum of {JsNumberText.Of(config.MaxSessions)} active sessions")
            );
        return MediaType(head.Header("Content-Type")) != "application/json"
            ? Answer(state, requestId, DaemonResponse.Text(415, "Content-Type must be application/json"))
            : AwaitBody(state, requestId, route, head, route.BodyCap ?? HttpRoutes.JsonBodyCap);
    }

    private static string MediaType(string? contentType)
    {
        var text = contentType ?? "";
        var semicolon = text.IndexOf(';', StringComparison.Ordinal);
        return JsWhiteSpace.Trim(semicolon < 0 ? text : text[..semicolon]);
    }

    private static ReduceResult RouteAttach(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        var port = state.Identity.Port;
        if (Origin.BearerToken(head) is not { } bearer || !Origin.ClaimsLocalPage(head, port))
            return Answer(state, requestId, HttpAnswers.Refuse(400, "refused: attach requires a local page"));
        var originError = head.Header("Origin") is null
            ? HttpAnswers.Refuse(400, "refused")
            : Origin.RequireLocalPageOrigin(head, port, state.Sessions.TokenIsLive);
        if (originError is not null)
            return Answer(state, requestId, originError);
        var (limiter, allowed) = state.Http.AttachLimiter.Allow(bearer, facts.NowMs);
        var limited = state with { Http = state.Http with { AttachLimiter = limiter } };
        return allowed
            ? AwaitBody(limited, requestId, route, head, route.BodyCap ?? HttpRoutes.JsonBodyCap)
            : Answer(limited, requestId, HttpAnswers.Refuse(429, "too many attach requests"));
    }

    private static ReduceResult RouteChatCode(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        if (head.Header(CliWire.OwnerTokenHeader) is not null)
            return RouteOwnerMint(state, requestId, head, facts, route);
        if (Guards.RequireExtensionOrigin(head, facts) is { } originRefusal)
            return Answer(state, requestId, originRefusal);
        var bearer = Origin.BearerToken(head);
        var record = bearer is null ? null : state.Sessions.FindActiveByToken(bearer);
        if (bearer is null || record is null)
            return Answer(state, requestId, HttpAnswers.Refuse(403, "refused"));
        var (limiter, allowed) = state.Http.AttachLimiter.Allow(bearer, facts.NowMs);
        var limited = state with { Http = state.Http with { AttachLimiter = limiter } };
        return allowed
            ? Mint(limited, requestId, record.SessionId, facts)
            : Answer(limited, requestId, HttpAnswers.Refuse(429, "too many requests"));
    }

    private static ReduceResult RouteOwnerMint(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        if (head.Header("Origin") is not null)
            return Answer(state, requestId, HttpAnswers.NoStore(400, "refused: the owner token takes no Origin"));
        if (!Guards.HasOwnerCredential(head, facts))
            return Answer(state, requestId, HttpAnswers.NoStore(401, "refused"));
        var (limiter, allowed) = state.Http.AttachLimiter.Allow(OwnerMintKey, facts.NowMs);
        var limited = state with { Http = state.Http with { AttachLimiter = limiter } };
        return allowed
            ? AwaitBody(limited, requestId, route, head, route.BodyCap ?? HttpRoutes.JsonBodyCap)
            : Answer(limited, requestId, HttpAnswers.NoStore(429, "too many requests"));
    }

    private static ReduceResult Mint(DaemonState state, long requestId, string sessionId, MessageFacts facts)
    {
        var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var code = SessionIds.CodeFrom(random.CodeBytes.Span);
        return Answer(
            state with { Http = state.Http with { Codes = state.Http.Codes.Mint(code, sessionId, facts.NowMs) } },
            requestId,
            HttpBodies.Code(code)
        );
    }

    private static ReduceResult RouteExchange(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts, HttpRoute route)
    {
        if (!Origin.IsLocalPageOrigin(head.Header("Origin"), state.Identity.Port))
            return Answer(state, requestId, HttpAnswers.NoStore(400, "refused"));
        var (limiter, allowed) = state.Http.ExchangeLimiter.Allow(ExchangeKey, facts.NowMs);
        var limited = state with { Http = state.Http with { ExchangeLimiter = limiter } };
        return allowed
            ? AwaitBody(limited, requestId, route, head, route.BodyCap ?? HttpRoutes.JsonBodyCap)
            : Answer(limited, requestId, HttpAnswers.NoStore(429, "too many requests"));
    }

    private static ReduceResult RouteClear(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        var refusal = head.Header("Origin") is not null
            ? Guards.RequirePinnedExtensionOrigin(head, facts)
            : Guards.RequireOwnerCredential(head, facts);
        return refusal is not null
            ? Answer(state, requestId, refusal)
            : new ReduceResult(state, [new Raise(new ClearDisconnectedSessions(requestId))]);
    }

    private static ReduceResult RouteLocal(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        if (head.Header("Origin") is not null)
            return Answer(state, requestId, HttpAnswers.Refuse(400, "refused: /sessions/local is loopback-only"));
        if (Guards.RequireOwnerCredential(head, facts) is { } ownerRefusal)
            return Answer(state, requestId, ownerRefusal);
        var sessions = new List<LocalSession>();
        foreach (var record in state.Sessions.Active())
        {
            if (record.Token.Reveal().Length > 0)
                sessions.Add(new LocalSession(record.SessionId, record.Cwd, record.AgentIdentity, record.FriendlyName, record.Token));
        }
        var projected = LocalSessions.Project(sessions, QueryString.Get(head.Query, "session"));
        return Answer(
            state,
            requestId,
            projected.Status == 404 ? HttpAnswers.Refuse(404, "refused") : HttpBodies.LocalSessionList(projected.Sessions)
        );
    }

    private static ReduceResult RouteWs(DaemonState state, long requestId, DaemonRequest head, MessageFacts facts)
    {
        var decision = WsUpgrade.Decide(head, facts, state.Identity.Port, state.Sessions);
        if (decision.Refusal is { } refusal)
            return Answer(state, requestId, refusal);
        var canUpgrade = WsUpgrade.CanUpgrade(head);
        return decision.PinOrigin is { } origin
            ? new ReduceResult(state, [new PinOriginForUpgrade(requestId, origin, canUpgrade)])
            : new ReduceResult(state, [UpgradeResponse(requestId, canUpgrade)]);
    }

    private static ReduceResult RouteCli(DaemonState state, long requestId, DaemonRequest head)
    {
        if (HostGuard.IsBrowserOrigin(head.Header("Origin")))
            return Answer(state, requestId, DaemonResponse.Text(400, "refused: /cli rejects a browser Origin"));
        if (CliSessionOf(state.Sessions, head) is not { } sessionId)
            return Answer(state, requestId, HttpAnswers.Refuse(401, "refused: invalid or unknown session capability"));
        var canUpgrade = WsUpgrade.CanUpgrade(head);
        if (state.Sessions.Get(sessionId) is { CliAttached: true, CliQuietSince: null, CliDetachedAt: null })
            return new ReduceResult(state, [UpgradeResponse(requestId, canUpgrade)]);
        return new ReduceResult(
            state with { Http = state.Http.WithCliUpgrade(new PendingCliUpgrade(requestId, sessionId, canUpgrade)) },
            [new Raise(new CliAttached(sessionId))]
        );
    }

    private static ReduceResult CliAttachSaved(DaemonState state, string sessionId)
    {
        var (http, upgrade) = state.Http.TakeCliUpgrade(sessionId);
        return upgrade is null
            ? new ReduceResult(state, [])
            : new ReduceResult(
                state with { Http = http },
                [new Raise(new SessionsChanged(sessionId)), UpgradeResponse(upgrade.RequestId, upgrade.CanUpgrade)]
            );
    }

    private static ReduceResult CliAttachFailed(DaemonState state, string sessionId)
    {
        var (http, upgrade) = state.Http.TakeCliUpgrade(sessionId);
        return upgrade is null
            ? new ReduceResult(state, [])
            : new ReduceResult(state with { Http = http }, [new Respond(upgrade.RequestId, DaemonResponse.InternalError)]);
    }

    internal static string? CliSessionOf(SessionsState sessions, DaemonRequest head) =>
        head.Header(CliWire.SessionIdHeader) is { Length: > 0 } sessionId
        && head.SessionToken is { } token
        && token.Reveal().Length > 0
        && sessions.Get(sessionId) is { State: SessionState.Active } record
        && record.Token.FixedTimeEquals(token)
            ? sessionId
            : null;

    internal static Respond UpgradeResponse(long requestId, bool canUpgrade) =>
        new(requestId, canUpgrade ? DaemonResponse.Upgrade() : DaemonResponse.Text(500, "upgrade failed"));

    private static ReduceResult Abandon(DaemonState state, long requestId) =>
        state.Http.Pending.ContainsKey(requestId)
            ? new ReduceResult(state with { Http = state.Http.Without(requestId) }, [])
            : new ReduceResult(state, []);

    private static ReduceResult Failed(DaemonState state, long requestId) =>
        state.Http.Pending.ContainsKey(requestId)
            ? new ReduceResult(
                state with { Http = state.Http.Without(requestId) },
                [new Respond(requestId, DaemonResponse.InternalError)]
            )
            : new ReduceResult(state, []);

    private static ReduceResult BodyArrived(DaemonState state, HttpBodyRead read, MessageFacts facts)
    {
        if (!state.Http.Pending.TryGetValue(read.RequestId, out var pending))
            return new ReduceResult(state, []);
        var open = state with { Http = state.Http.Without(read.RequestId) };
        if (pending.Route == nameof(RouteId.SecretIntakePost))
            return SecretIntake.Body(open, pending, read, facts);
        if (pending.Route == nameof(RouteId.ServiceApi))
            return ServiceApi.Body(open, pending, read, facts);
        if (pending.Route == nameof(RouteId.AssetUpload))
            return AssetRoutes.Body(open, pending, read, facts);
        if (pending.Route == nameof(RouteId.JobCredentials))
            return JobCredentialsRoute.Body(open, pending, read, facts);
        if (pending.Route is nameof(RouteId.SettingsSession) or nameof(RouteId.SettingsSites))
            return SettingsRoutes.Body(open, pending, read, facts);
        if (read.TooLarge)
            return Answer(open, read.RequestId, HttpAnswers.PayloadTooLarge);
        return pending.Route switch
        {
            nameof(RouteId.Start) => StartBody(open, pending, read.Body.Span),
            nameof(RouteId.Attach) => AttachBody(open, pending, read.Body.Span),
            nameof(RouteId.ChatCode) => OwnerMintBody(open, pending, read.Body.Span, facts),
            nameof(RouteId.ChatExchange) => ExchangeBody(open, pending, read.Body.Span, facts),
            nameof(RouteId.Overwatch) => Dg.Daemon.Overwatch.OverwatchRoutes.Body(open, pending, read, facts),
            _ => Answer(open, read.RequestId, DaemonResponse.InternalError),
        };
    }

    private static ReduceResult StartBody(DaemonState open, PendingRequest pending, ReadOnlySpan<byte> body)
    {
        if (!JsJson.TryParse(body, out var input))
            return Answer(open, pending.RequestId, DaemonResponse.Text(400, "invalid JSON body"));
        if (input!.Kind is not (JsKind.Object or JsKind.Array))
            return Answer(open, pending.RequestId, DaemonResponse.Text(400, "body must be an object"));
        if (TextOf(input, "cwd") is not { } cwd || JsWhiteSpace.Trim(cwd).Length == 0)
            return Answer(open, pending.RequestId, DaemonResponse.Text(400, "cwd is required"));
        var role = TextOf(input, "role") == "orchestrator" ? "orchestrator" : "agent";
        var workset = TextOf(input, "workset") is { } rawWorkset && JsWhiteSpace.Trim(rawWorkset) is { Length: > 0 } trimmed ? trimmed : null;
        var identity = TextOf(input, "agentIdentity") is { } rawIdentity && JsWhiteSpace.Trim(rawIdentity) is { Length: > 0 } named ? named : "agent";
        var wait = input.TryGetProperty("waitForExtension", out var waitValue) && waitValue is { Kind: JsKind.Boolean } && waitValue.AsBoolean();
        var request = new StartRequest(cwd, role, workset, identity);
        return new ReduceResult(
            open with { Http = open.Http.With(pending with { Start = new PendingStart(request.Cwd, request.Role, request.Workset, request.AgentIdentity, wait) }) },
            [new ResolveCwd(pending.RequestId, request.Cwd)]
        );
    }

    private static ReduceResult AttachBody(DaemonState open, PendingRequest pending, ReadOnlySpan<byte> body)
    {
        if (!JsJson.TryParse(body, out var input))
            return Answer(open, pending.RequestId, HttpAnswers.Refuse(400, "invalid JSON body"));
        var request = SessionConnect.ValidateAttachRequest(input);
        if (!request.IsOk)
            return Answer(open, pending.RequestId, HttpAnswers.Refuse(400, request.Error ?? ""));
        var records = open.Sessions.Active();
        var bearer = Origin.BearerToken(pending.Head) ?? "";
        string? caller = null;
        var candidates = new List<LocalAttachCandidate>(records.Count);
        foreach (var record in records)
        {
            if (caller is null && TokenEquality.Equal(record.Token.Reveal(), bearer))
                caller = record.SessionId;
            candidates.Add(new LocalAttachCandidate(record.SessionId, record.Role, record.Presence, "active"));
        }
        var decision = SessionConnect.DecideLocalAttach(request.Value!.SessionId, caller, candidates);
        if (decision.Action == "reject")
            return Answer(open, pending.RequestId, HttpAnswers.Refuse(decision.Status, decision.Message));
        var match = open.Sessions.Get(decision.SessionIds[0]);
        return Answer(
            open,
            pending.RequestId,
            match is { State: SessionState.Active }
                ? HttpBodies.Attached(match, open.Identity.Port)
                : HttpAnswers.Refuse(404, "That session is not active.")
        );
    }

    private static ReduceResult OwnerMintBody(DaemonState open, PendingRequest pending, ReadOnlySpan<byte> body, MessageFacts facts)
    {
        if (!JsJson.TryParse(body, out var input) || input!.Kind == JsKind.Null)
            return Answer(open, pending.RequestId, HttpAnswers.NoStore(400, "invalid JSON body"));
        if (TextOf(input, "sessionId") is not { Length: > 0 } rawSessionId)
            return Answer(open, pending.RequestId, HttpAnswers.NoStore(400, "body must carry a sessionId"));
        var sessionId = new ChatCodeRequest(rawSessionId).SessionId;
        return open.Sessions.Get(sessionId) is { State: SessionState.Active } record
            ? Mint(open, pending.RequestId, record.SessionId, facts)
            : Answer(open, pending.RequestId, HttpAnswers.NoStore(404, "no such session"));
    }

    private static ReduceResult ExchangeBody(DaemonState open, PendingRequest pending, ReadOnlySpan<byte> body, MessageFacts facts)
    {
        if (!JsJson.TryParse(body, out var input) || input!.Kind == JsKind.Null)
            return Answer(open, pending.RequestId, HttpAnswers.NoStore(400, "invalid JSON body"));
        if (TextOf(input, "code") is not { Length: > 0 } rawCode)
            return Answer(open, pending.RequestId, HttpAnswers.NoStore(400, "refused: body must carry a code"));
        var code = new ChatExchangeRequest(new Secret(rawCode)).Code.Reveal();
        var (codes, sessionId) = open.Http.Codes.Redeem(code, facts.NowMs);
        var spent = open with { Http = open.Http with { Codes = codes } };
        return sessionId is not null && spent.Sessions.Get(sessionId) is { State: SessionState.Active } record
            ? Answer(spent, pending.RequestId, HttpBodies.Exchanged(record, spent.Identity.Port))
            : Answer(spent, pending.RequestId, HttpAnswers.NoStore(404, "no such code"));
    }

    private static string? TextOf(JsValue input, string name) =>
        input.TryGetProperty(name, out var value) && value is { Kind: JsKind.String } ? value.AsString() : null;
}
