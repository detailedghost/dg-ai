using System.Buffers.Text;
using System.Text;
using System.Text.Json;
using Dg.Core.Json;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Serve;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Http;

public sealed class SessionRoutesTests
{
    private const string Extension = "moz-extension://aaaa";

    private static string LocalOrigin(SessionRig rig) => $"http://127.0.0.1:{rig.Port}";

    private static IReadOnlyDictionary<string, string> Local(SessionRig rig, string? bearer = null)
    {
        var map = new Dictionary<string, string>(SessionRig.JsonHeaders, StringComparer.OrdinalIgnoreCase) { ["Origin"] = LocalOrigin(rig) };
        if (bearer is not null)
            map["Authorization"] = $"Bearer {bearer}";
        return map;
    }

    private static IReadOnlyDictionary<string, string> Bearer(string? origin, string token)
    {
        var map = new Dictionary<string, string>(SessionRig.JsonHeaders, StringComparer.OrdinalIgnoreCase) { ["Authorization"] = $"Bearer {token}" };
        if (origin is not null)
            map["Origin"] = origin;
        return map;
    }

    private static string Text(DaemonResponse response) => Heads.Text(response);

    private static bool HasHeader(DaemonResponse response, string name, string value) =>
        response.Headers.Any(pair => string.Equals(pair.Key, name, StringComparison.OrdinalIgnoreCase) && pair.Value == value);

    private static (SessionRig Rig, SessionRecord Caller, SessionRecord Target) WithAttachableTarget()
    {
        var rig = new SessionRig();
        var caller = rig.StartSession();
        var target = rig.StartSession();
        rig.Send(new CliAttached(target.SessionId));
        return (rig, caller, target);
    }

    [Fact]
    public void Attach_NoBearer_Answers400RequiresALocalPage()
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/attach", "{}", SessionRig.JsonHeaders);

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: attach requires a local page", Text(answer));
        Assert.True(answer.NoSniff);
    }

    [Fact]
    public void Attach_BearerWithNoOrigin_Answers400Refused()
    {
        var rig = new SessionRig();
        var caller = rig.StartSession();

        var answer = rig.Request("POST", "/attach", "{}", Bearer(null, caller.Token.Reveal()));

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused", Text(answer));
    }

    [Fact]
    public void Attach_ForeignOriginWithABearer_IsNotALocalPageClaim()
    {
        var rig = new SessionRig();
        var caller = rig.StartSession();

        var answer = rig.Request("POST", "/attach", "{}", Bearer("https://evil.example", caller.Token.Reveal()));

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: attach requires a local page", Text(answer));
    }

    [Fact]
    public void Attach_LocalOriginWithAStaleBearer_Answers403Refused()
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/attach", "{}", Local(rig, "stale"));

        Assert.Equal(403, answer.Status);
        Assert.Equal("refused", Text(answer));
    }

    [Fact]
    public void Attach_NoSessionIdInTheBody_Answers400ChooseASession()
    {
        var (rig, caller, _) = WithAttachableTarget();

        var answer = rig.Request("POST", "/attach", "{}", Local(rig, caller.Token.Reveal()));

        Assert.Equal(400, answer.Status);
        Assert.Equal("Choose a session to attach.", Text(answer));
    }

    [Fact]
    public void Attach_InvalidIntent_Answers400WithTheValidatorText()
    {
        var (rig, caller, _) = WithAttachableTarget();
        const string Body = """{"intent":"detach"}""";
        var expected = SessionConnect.ValidateAttachRequest(JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Body))).Error;

        var answer = rig.Request("POST", "/attach", Body, Local(rig, caller.Token.Reveal()));

        Assert.Equal(400, answer.Status);
        Assert.Equal(expected, Text(answer));
    }

    [Fact]
    public void Attach_SessionWithALiveCliClaim_ReturnsItsCredentials()
    {
        var (rig, caller, target) = WithAttachableTarget();

        var answer = rig.Request("POST", "/attach", $$"""{"sessionId":"{{target.SessionId}}"}""", Local(rig, caller.Token.Reveal()));

        Assert.Equal(200, answer.Status);
        var only = SessionRig.Parse(answer).GetProperty("sessions").EnumerateArray().Single();
        Assert.Equal(target.SessionId, only.GetProperty("sessionId").GetString());
        Assert.Equal(target.Token.Reveal(), only.GetProperty("token").GetString());
        Assert.Equal(rig.Port, only.GetProperty("port").GetInt32());
        Assert.Equal(target.AgentIdentity, only.GetProperty("agentIdentity").GetString());
        Assert.Equal(target.FriendlyName, only.GetProperty("friendlyName").GetString());
    }

    [Fact]
    public void Attach_IdleOrCallerOrUnknownOrOrchestratorSession_Answers404NotActive()
    {
        var rig = new SessionRig();
        var caller = rig.StartSession();
        var idle = rig.StartSession();
        var orchestrator = rig.StartSession(role: "orchestrator");
        rig.Send(new CliAttached(orchestrator.SessionId));
        rig.Send(new CliAttached(caller.SessionId));

        foreach (var id in new[] { idle.SessionId, caller.SessionId, "unknown", orchestrator.SessionId })
        {
            var answer = rig.Request("POST", "/attach", $$"""{"sessionId":"{{id}}"}""", Local(rig, caller.Token.Reveal()));

            Assert.Equal(404, answer.Status);
            Assert.Equal("That session is not active.", Text(answer));
        }
    }

    [Fact]
    public void Attach_ThirtyRequestsPerTokenInAMinute_ThenTooMany()
    {
        var (rig, caller, _) = WithAttachableTarget();
        var headers = Local(rig, caller.Token.Reveal());

        for (var i = 0; i < AttachLimiter.Limit; i++)
            Assert.Equal(400, rig.Request("POST", "/attach", "{}", headers).Status);
        var refused = rig.Request("POST", "/attach", "{}", headers);

        Assert.Equal(429, refused.Status);
        Assert.Equal("too many attach requests", Text(refused));
        rig.Now = rig.Now.AddMilliseconds(AttachLimiter.WindowMs + 1);
        Assert.Equal(400, rig.Request("POST", "/attach", "{}", headers).Status);
    }

    [Fact]
    public void ChatCode_ExtensionOriginAndALiveBearer_MintsACodeFromTheMessageRandomBlock()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();

        var seen = rig.Messages.Count;

        var answer = rig.Request("POST", "/chat/code", "{}", Bearer(Origin.ChromeExtensionOrigin, record.Token.Reveal()));

        Assert.Equal(200, answer.Status);
        Assert.True(answer.NoSniff);
        Assert.True(HasHeader(answer, "Cache-Control", "no-store"));
        var code = SessionRig.Parse(answer).GetProperty("code").GetString()!;
        Assert.Contains(rig.Facts.Skip(seen), facts => facts.Random is { } block && Base64Url.EncodeToString(block.CodeBytes.Span) == code);
        Assert.Equal(32, code.Length);
    }

    [Fact]
    public void ChatCode_BearerPath_RefusesEachBadCredentialWithTheBunStatus()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var token = record.Token.Reveal();

        Assert.Equal(403, rig.Request("POST", "/chat/code", "{}", Bearer(Origin.ChromeExtensionOrigin, "stale")).Status);
        Assert.Equal(403, rig.Request("POST", "/chat/code", "{}", new Dictionary<string, string> { ["Origin"] = Origin.ChromeExtensionOrigin }).Status);
        var foreign = rig.Request("POST", "/chat/code", "{}", Bearer("https://evil.example", token));
        Assert.Equal(400, foreign.Status);
        Assert.Equal("refused: requires the DeeGee extension Origin", Text(foreign));
        Assert.Equal(400, rig.Request("POST", "/chat/code", "{}", Bearer(null, token)).Status);
    }

    [Fact]
    public void ChatCode_BearerOfAClosedSession_Answers403()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));

        Assert.Equal(403, rig.Request("POST", "/chat/code", "{}", Bearer(Origin.ChromeExtensionOrigin, record.Token.Reveal())).Status);
    }

    [Fact]
    public void ChatCode_OwnerPath_MintsForAnActiveSessionAndSetsNoStore()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();

        var answer = rig.Post("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""");

        Assert.Equal(200, answer.Status);
        Assert.True(HasHeader(answer, "Cache-Control", "no-store"));
        Assert.Equal(32, SessionRig.Parse(answer).GetProperty("code").GetString()!.Length);
    }

    [Theory]
    [InlineData("{", 400, "invalid JSON body")]
    [InlineData("{}", 400, "body must carry a sessionId")]
    [InlineData("""{"sessionId":""}""", 400, "body must carry a sessionId")]
    [InlineData("""{"sessionId":"unknown"}""", 404, "no such session")]
    public void ChatCode_OwnerPath_BodyFailures(string body, int status, string text)
    {
        var rig = new SessionRig();

        var answer = rig.Post("/chat/code", body);

        Assert.Equal(status, answer.Status);
        Assert.Equal(text, Text(answer));
        Assert.True(HasHeader(answer, "Cache-Control", "no-store"));
    }

    [Fact]
    public void ChatCode_OwnerPath_OriginWrongTokenAndClosedSession()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var body = $$"""{"sessionId":"{{record.SessionId}}"}""";

        var withOrigin = rig.Request("POST", "/chat/code", body, Local(rig), owner: true);
        var wrong = rig.Request("POST", "/chat/code", body, new Dictionary<string, string> { ["X-Dg-Owner-Token"] = "nope-nope-nope-nope" });
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));
        var closed = rig.Post("/chat/code", body);

        Assert.Equal((400, "refused: the owner token takes no Origin"), (withOrigin.Status, Text(withOrigin)));
        Assert.Equal((401, "refused"), (wrong.Status, Text(wrong)));
        Assert.Equal((404, "no such session"), (closed.Status, Text(closed)));
    }

    [Fact]
    public void ChatCode_OwnerHeaderPresentButEmpty_StillTakesTheOwnerPath()
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/chat/code", "{}", new Dictionary<string, string> { ["X-Dg-Owner-Token"] = "" });

        Assert.Equal(401, answer.Status);
    }

    [Fact]
    public void ChatCode_MintsShareTheAttachLimiterAndTheOwnerPathCountsUnderOneKey()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var body = $$"""{"sessionId":"{{record.SessionId}}"}""";

        for (var i = 0; i < AttachLimiter.Limit; i++)
            Assert.Equal(200, rig.Post("/chat/code", body).Status);
        var refused = rig.Post("/chat/code", body);

        Assert.Equal(429, refused.Status);
        Assert.Equal("too many requests", Text(refused));
    }

    [Fact]
    public void Exchange_CodeWorksOnceAndTheReplyHasTheFiveCredentialKeys()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var code = rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!;
        var body = $$"""{"code":"{{code}}"}""";

        var first = rig.Request("POST", "/chat/exchange", body, Local(rig));
        var second = rig.Request("POST", "/chat/exchange", body, Local(rig));

        Assert.Equal(200, first.Status);
        var json = SessionRig.Parse(first);
        Assert.Equal(["agentIdentity", "friendlyName", "port", "sessionId", "token"], json.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(record.Token.Reveal(), json.GetProperty("token").GetString());
        Assert.True(HasHeader(first, "Cache-Control", "no-store"));
        Assert.Equal((404, "no such code"), (second.Status, Text(second)));
    }

    [Fact]
    public void Exchange_CodeOlderThanSixtySeconds_Fails()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var live = rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!;
        var late = rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!;

        rig.Now = rig.Now.AddMilliseconds(PageCodes.DefaultTtlMs - 1);
        Assert.Equal(200, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{live}}"}""", Local(rig)).Status);
        rig.Now = rig.Now.AddMilliseconds(2);

        var answer = rig.Request("POST", "/chat/exchange", $$"""{"code":"{{late}}"}""", Local(rig));

        Assert.Equal((404, "no such code"), (answer.Status, Text(answer)));
    }

    [Fact]
    public void Exchange_CodeOfASessionThatClosedSinceTheMint_Answers404()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var code = rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!;
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));

        Assert.Equal(404, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{code}}"}""", Local(rig)).Status);
    }

    [Theory]
    [InlineData("{", 400, "invalid JSON body")]
    [InlineData("{}", 400, "refused: body must carry a code")]
    [InlineData("""{"code":""}""", 400, "refused: body must carry a code")]
    [InlineData("""{"code":7}""", 400, "refused: body must carry a code")]
    [InlineData("""{"code":"unknown"}""", 404, "no such code")]
    public void Exchange_BodyFailures(string body, int status, string text)
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/chat/exchange", body, Local(rig));

        Assert.Equal((status, text), (answer.Status, Text(answer)));
        Assert.True(HasHeader(answer, "Cache-Control", "no-store"));
    }

    [Fact]
    public void Exchange_AcceptedHead_AsksForTheBodyWithTheSmallCodeCap()
    {
        var rig = new SessionRig();
        rig.Send(new HttpRequestReceived(7, Heads.Of("POST", "/chat/exchange", "", ("Host", rig.Loopback), ("Content-Type", "application/json"), ("Origin", LocalOrigin(rig)))));

        var read = Assert.Single(rig.EffectsOf<ReadBody>());

        Assert.Equal(1024, read.Cap);
    }

    [Fact]
    public void Exchange_NotALocalPageOrigin_Answers400Refused()
    {
        var rig = new SessionRig();

        var foreign = rig.Request("POST", "/chat/exchange", "{}", new Dictionary<string, string> { ["Origin"] = "https://evil.example" });
        var none = rig.Request("POST", "/chat/exchange", "{}", SessionRig.JsonHeaders);

        Assert.Equal((400, "refused"), (foreign.Status, Text(foreign)));
        Assert.Equal((400, "refused"), (none.Status, Text(none)));
    }

    [Fact]
    public void Exchange_HasItsOwnLimiter_ThirtyAnswersThenTooManyRequests()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        for (var i = 0; i < AttachLimiter.Limit; i++)
            Assert.Equal(200, rig.Post("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").Status);

        for (var i = 0; i < AttachLimiter.Limit; i++)
            Assert.Equal(404, rig.Request("POST", "/chat/exchange", """{"code":"x"}""", Local(rig)).Status);
        var refused = rig.Request("POST", "/chat/exchange", """{"code":"x"}""", Local(rig));

        Assert.Equal((429, "too many requests"), (refused.Status, Text(refused)));
    }

    [Fact]
    public void PageCodes_SeventeenMints_DropTheOldestAndKeepSixteen()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var codes = Enumerable
            .Range(0, 17)
            .Select(_ => rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!)
            .ToList();

        Assert.Equal(404, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{codes[0]}}"}""", Local(rig)).Status);
        Assert.Equal(200, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{codes[1]}}"}""", Local(rig)).Status);
        Assert.Equal(200, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{codes[16]}}"}""", Local(rig)).Status);
    }

    [Fact]
    public void SessionsClear_OwnerCredential_ClosesEveryUnclaimedSessionInOrderThenMaintainsTheArchive()
    {
        var rig = new SessionRig();
        var first = rig.StartSession();
        var claimed = rig.StartSession();
        var third = rig.StartSession();
        rig.Send(new CliAttached(claimed.SessionId));
        rig.Clear();

        var answer = rig.Post("/sessions/clear", "{}");

        Assert.Equal(200, answer.Status);
        var closed = SessionRig.Parse(answer).GetProperty("closed").EnumerateArray().Select(item => item.GetString()).ToList();
        Assert.Equal([first.SessionId, third.SessionId], closed);
        Assert.All(rig.EffectsOf<ArchiveSession>(), archive => Assert.Equal("expired", archive.Reason));
        var order = rig.Effects.Select(effect => effect.GetType()).ToList();
        Assert.True(order.LastIndexOf(typeof(ArchiveSession)) < order.IndexOf(typeof(MaintainArchive)));
        Assert.Equal(SessionState.Active, rig.State.Sessions.Get(claimed.SessionId)!.State);
    }

    [Fact]
    public void SessionsClear_NoCredential_Answers401()
    {
        var rig = new SessionRig();
        rig.StartSession();

        var answer = rig.Request("POST", "/sessions/clear", "{}", SessionRig.JsonHeaders);

        Assert.Equal((401, "refused"), (answer.Status, Text(answer)));
        Assert.Equal(1, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void SessionsClear_PinnedExtensionOrigin_Works_AndOtherOriginsAreRefused()
    {
        var rig = new SessionRig { PinnedOrigin = Extension };
        rig.StartSession();

        var other = rig.Request("POST", "/sessions/clear", "{}", new Dictionary<string, string> { ["Origin"] = "moz-extension://bbbb" });
        var ok = rig.Request("POST", "/sessions/clear", "{}", new Dictionary<string, string> { ["Origin"] = Extension });

        Assert.Equal((400, "refused: Origin does not match a pinned extension origin"), (other.Status, Text(other)));
        Assert.Equal(200, ok.Status);
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void SessionsClear_OriginWinsOverTheOwnerHeader_AndNothingPinnedIsRefused()
    {
        var pinned = new SessionRig { PinnedOrigin = Extension };
        var unpinned = new SessionRig();

        var both = pinned.Request("POST", "/sessions/clear", "{}", new Dictionary<string, string> { ["Origin"] = Extension }, owner: true);
        var none = unpinned.Request("POST", "/sessions/clear", "{}", new Dictionary<string, string> { ["Origin"] = Extension });

        Assert.Equal("""{"closed":[]}""", Text(both));
        Assert.Equal((400, "refused: no authenticated extension origin is pinned"), (none.Status, Text(none)));
    }

    [Fact]
    public void SessionsLocal_Listing_CarriesNoTokenAndANamedSessionCarriesItsOwn()
    {
        var rig = new SessionRig();
        var first = rig.StartSession();
        var second = rig.StartSession();

        var listing = SessionRig.Parse(rig.Get("/sessions/local"));
        var named = SessionRig.Parse(rig.Get($"/sessions/local?session={second.SessionId}"));

        var items = listing.GetProperty("sessions").EnumerateArray().ToList();
        Assert.Equal([first.SessionId, second.SessionId], items.Select(item => item.GetProperty("sessionId").GetString()));
        Assert.All(items, item => Assert.False(item.TryGetProperty("token", out _)));
        Assert.Equal(["agentIdentity", "cwd", "friendlyName", "sessionId"], items[0].EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        var only = named.GetProperty("sessions").EnumerateArray().Single();
        Assert.Equal(second.Token.Reveal(), only.GetProperty("token").GetString());
        Assert.Equal(second.Cwd, only.GetProperty("cwd").GetString());
    }

    [Fact]
    public void SessionsLocal_EmptyQueryUnknownSessionOriginAndCredentials()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();

        Assert.Equal(1, SessionRig.Parse(rig.Get("/sessions/local?session=")).GetProperty("sessions").GetArrayLength());
        var unknown = rig.Get("/sessions/local?session=nope");
        var origin = rig.Request("GET", "/sessions/local", null, new Dictionary<string, string> { ["Origin"] = "https://evil.example" }, owner: true);
        var missing = rig.Request("GET", "/sessions/local");
        var wrong = rig.Request("GET", "/sessions/local", null, new Dictionary<string, string> { ["X-Dg-Owner-Token"] = "wrong-owner-token-value" });

        Assert.Equal((404, "refused"), (unknown.Status, Text(unknown)));
        Assert.Equal((400, "refused: /sessions/local is loopback-only"), (origin.Status, Text(origin)));
        Assert.Equal((401, "refused"), (missing.Status, Text(missing)));
        Assert.Equal(401, wrong.Status);
        Assert.NotNull(record);
    }

    [Fact]
    public void SessionsLocal_ClosedSession_IsNotListed()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        rig.Send(new CloseSession(record.SessionId, CloseReason.Cli));

        Assert.Equal(0, SessionRig.Parse(rig.Get("/sessions/local")).GetProperty("sessions").GetArrayLength());
        Assert.Equal(404, rig.Get($"/sessions/local?session={record.SessionId}").Status);
    }

    [Theory]
    [InlineData(AttachLimiter.WindowMs - 1, 429)]
    [InlineData(AttachLimiter.WindowMs, 400)]
    public void Attach_LimiterWindow_ReopensExactlyOneWindowAfterTheHitsAndTakesTheTimeFromTheMessage(long later, int status)
    {
        var (rig, caller, _) = WithAttachableTarget();
        var headers = Local(rig, caller.Token.Reveal());
        for (var i = 0; i < AttachLimiter.Limit; i++)
            Assert.Equal(400, rig.Request("POST", "/attach", "{}", headers).Status);

        rig.Now = rig.Now.AddMilliseconds(later);

        Assert.Equal(status, rig.Request("POST", "/attach", "{}", headers).Status);
    }

    [Fact]
    public void Attach_LimiterWindow_SlidesSoOnlyTheOldHitsFreeTheirSlots()
    {
        var (rig, caller, _) = WithAttachableTarget();
        var headers = Local(rig, caller.Token.Reveal());
        for (var i = 0; i < 10; i++)
            Assert.Equal(400, rig.Request("POST", "/attach", "{}", headers).Status);
        rig.Now = rig.Now.AddMilliseconds(30_000);
        for (var i = 0; i < AttachLimiter.Limit - 10; i++)
            Assert.Equal(400, rig.Request("POST", "/attach", "{}", headers).Status);
        Assert.Equal(429, rig.Request("POST", "/attach", "{}", headers).Status);

        rig.Now = rig.Now.AddMilliseconds(AttachLimiter.WindowMs - 30_000);
        for (var i = 0; i < 10; i++)
            Assert.Equal(400, rig.Request("POST", "/attach", "{}", headers).Status);

        Assert.Equal(429, rig.Request("POST", "/attach", "{}", headers).Status);
    }

    [Fact]
    public void Attach_LimiterIsKeyedByTheBearerSoAnotherSessionIsNotThrottled()
    {
        var (rig, caller, target) = WithAttachableTarget();
        for (var i = 0; i < AttachLimiter.Limit; i++)
            rig.Request("POST", "/attach", "{}", Local(rig, caller.Token.Reveal()));
        Assert.Equal(429, rig.Request("POST", "/attach", "{}", Local(rig, caller.Token.Reveal())).Status);

        var other = rig.Request("POST", "/attach", "{}", Local(rig, target.Token.Reveal()));

        Assert.Equal(400, other.Status);
        Assert.Equal("Choose a session to attach.", Text(other));
    }

    [Theory]
    [InlineData(AttachLimiter.WindowMs - 1, 429, "too many requests")]
    [InlineData(AttachLimiter.WindowMs, 404, "no such code")]
    public void Exchange_LimiterWindow_ReopensExactlyOneWindowAfterTheHits(long later, int status, string text)
    {
        var rig = new SessionRig();
        for (var i = 0; i < AttachLimiter.Limit; i++)
            Assert.Equal(404, rig.Request("POST", "/chat/exchange", """{"code":"x"}""", Local(rig)).Status);

        rig.Now = rig.Now.AddMilliseconds(later);

        var answer = rig.Request("POST", "/chat/exchange", """{"code":"x"}""", Local(rig));
        Assert.Equal((status, text), (answer.Status, Text(answer)));
    }

    [Theory]
    [InlineData(PageCodes.DefaultTtlMs - 1, 200)]
    [InlineData(PageCodes.DefaultTtlMs, 404)]
    [InlineData(PageCodes.DefaultTtlMs + 1, 404)]
    public void Exchange_CodeAgeIsMeasuredFromTheMessageTime_SoSixtySecondsExactlyIsAlreadyExpired(long age, int status)
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var code = rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!;

        rig.Now = rig.Now.AddMilliseconds(age);
        var answer = rig.Request("POST", "/chat/exchange", $$"""{"code":"{{code}}"}""", Local(rig));

        Assert.Equal(status, answer.Status);
    }

    [Fact]
    public void Exchange_SeventeenCodesMintedAtDifferentTimes_DropsTheOldestByInsertionOrderAndKeepsTheRest()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var codes = new List<string>();
        for (var i = 0; i < PageCodes.DefaultMax + 1; i++)
        {
            rig.Now = rig.Now.AddMilliseconds(1_000);
            codes.Add(rig.Json("/chat/code", $$"""{"sessionId":"{{record.SessionId}}"}""").GetProperty("code").GetString()!);
        }

        Assert.Equal(404, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{codes[0]}}"}""", Local(rig)).Status);
        foreach (var code in codes.Skip(1))
            Assert.Equal(200, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{code}}"}""", Local(rig)).Status);
    }

    [Fact]
    public void Exchange_FullSetOfExpiredCodes_IsClearedByTheNextMintAndNoStaleCodeRedeems()
    {
        var rig = new SessionRig();
        var record = rig.StartSession();
        var body = $$"""{"sessionId":"{{record.SessionId}}"}""";
        var stale = new List<string>();
        for (var i = 0; i < PageCodes.DefaultMax; i++)
            stale.Add(rig.Json("/chat/code", body).GetProperty("code").GetString()!);
        rig.Now = rig.Now.AddMilliseconds(PageCodes.DefaultTtlMs);

        var fresh = rig.Json("/chat/code", body).GetProperty("code").GetString()!;

        Assert.Equal(200, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{fresh}}"}""", Local(rig)).Status);
        Assert.Equal(404, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{stale[^1]}}"}""", Local(rig)).Status);
    }

    [Fact]
    public async Task ChatCode_OwnerPathOnTheRealSocket_WritesNoStoreAndNoSniffAndAFourOhFourCarriesNeitherHardeningHeader()
    {
        await using var run = ServeSessions.NewRun();
        var started = await ServeSessions.StartAsync(run, run.Root, TestContext.Current.CancellationToken);
        var body = Encoding.UTF8.GetBytes($$"""{"sessionId":"{{started.GetProperty("sessionId").GetString()}}"}""");
        var head = $"POST /chat/code HTTP/1.1\r\nHost: 127.0.0.1:{run.Port}\r\nX-Dg-Owner-Token: {ServeSessions.OwnerOf(run)}\r\nContent-Type: application/json\r\nContent-Length: {body.Length}\r\nConnection: close";

        var minted = await ServeSessions.RawAsync(run, head, body, TestContext.Current.CancellationToken);
        var missing = await ServeSessions.RawAsync(run, $"GET /nope HTTP/1.1\r\nHost: 127.0.0.1:{run.Port}\r\nConnection: close", default, TestContext.Current.CancellationToken);

        Assert.Equal(200, minted.Status);
        Assert.Equal("no-store", minted.Headers["Cache-Control"]);
        Assert.Equal("nosniff", minted.Headers["X-Content-Type-Options"]);
        Assert.StartsWith("application/json", minted.Headers["Content-Type"], StringComparison.Ordinal);
        Assert.Equal(404, missing.Status);
        Assert.Equal("not found", missing.Text);
        foreach (var name in new[] { "Cache-Control", "X-Frame-Options", "Content-Security-Policy", "X-Content-Type-Options" })
            Assert.DoesNotContain(name, missing.Headers.Keys, StringComparer.OrdinalIgnoreCase);
    }
}
