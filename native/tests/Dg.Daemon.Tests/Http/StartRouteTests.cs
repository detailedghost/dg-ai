using System.Text;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Http;

public sealed class StartRouteTests
{
    private static readonly IReadOnlyDictionary<string, string> Json = SessionRig.JsonHeaders;

    private static string Text(DaemonResponse response) => Heads.Text(response);

    [Fact]
    public void Start_Accepted_AnswersTheBunKeysWithExtensionLinkedFalse()
    {
        var rig = new SessionRig();

        var answer = rig.Post("/start", $$"""{"cwd":"{{SessionRig.Cwd}}","role":"orchestrator","workset":" w1 ","agentIdentity":" claude "}""");

        Assert.Equal(200, answer.Status);
        Assert.True(answer.NoSniff);
        var body = SessionRig.Parse(answer);
        Assert.Equal(
            ["agentIdentity", "extensionLinked", "friendlyName", "port", "sessionId", "token"],
            body.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal)
        );
        Assert.Equal(rig.Port, body.GetProperty("port").GetInt32());
        Assert.Equal("claude", body.GetProperty("agentIdentity").GetString());
        Assert.False(body.GetProperty("extensionLinked").GetBoolean());
        var record = rig.State.Sessions.Get(body.GetProperty("sessionId").GetString()!)!;
        Assert.Equal("w1", record.Workset);
        Assert.Equal("orchestrator", record.Role);
        Assert.Equal(record.Token.Reveal(), body.GetProperty("token").GetString());
        Assert.Equal(record.FriendlyName, body.GetProperty("friendlyName").GetString());
    }

    [Fact]
    public void Start_UnknownRoleAndBlankIdentity_FallBackToAgent()
    {
        var rig = new SessionRig();

        var body = rig.Json("/start", $$"""{"cwd":"{{SessionRig.Cwd}}","role":"nonsense","agentIdentity":"   "}""");

        Assert.Equal("agent", body.GetProperty("agentIdentity").GetString());
        Assert.Equal("agent", rig.State.Sessions.Get(body.GetProperty("sessionId").GetString()!)!.Role);
    }

    [Fact]
    public void Start_NonStringWorkset_IsStoredAsNoWorkset()
    {
        var rig = new SessionRig();

        var body = rig.Json("/start", $$"""{"cwd":"{{SessionRig.Cwd}}","workset":5}""");

        Assert.Null(rig.State.Sessions.Get(body.GetProperty("sessionId").GetString()!)!.Workset);
    }

    [Fact]
    public void Start_OriginHeader_Answers400AndNeverReadsTheBody()
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/start", "{}", Merge(("Origin", "https://evil.example")), owner: true);

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: /start accepts only local CLI callers", Text(answer));
        Assert.True(answer.NoSniff);
        Assert.Empty(rig.EffectsOf<ReadBody>());
    }

    [Fact]
    public void Start_MissingOrWrongOwnerToken_Answers401BeforeTheCapacityCheckAndBeforeTheBody()
    {
        var rig = new SessionRig(state => state with { Sessions = SessionsState.Empty with { Config = new SessionConfig { MaxSessions = 0 } } });

        var missing = rig.Request("POST", "/start", "{}", Json);
        var wrong = rig.Request("POST", "/start", "{}", Merge(("X-Dg-Owner-Token", "not-the-owner-token-value")));

        Assert.Equal(401, missing.Status);
        Assert.Equal("refused", Text(missing));
        Assert.Equal(401, wrong.Status);
        Assert.Empty(rig.EffectsOf<ReadBody>());
    }

    [Fact]
    public void Start_OriginIsCheckedBeforeTheOwnerToken()
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/start", "{}", Merge(("Origin", "http://127.0.0.1:1")), owner: false);

        Assert.Equal(400, answer.Status);
    }

    [Fact]
    public void Start_AtCapacityWithTheOwnerToken_Answers429BeforeReadingTheBody()
    {
        var rig = new SessionRig(state => state with { Sessions = SessionsState.Empty with { Config = new SessionConfig { MaxSessions = 0 } } });

        var answer = rig.Request("POST", "/start", "{}", Json, owner: true);

        Assert.Equal(429, answer.Status);
        Assert.Equal("refused: daemon already holds the maximum of 0 active sessions", Text(answer));
        Assert.Empty(rig.EffectsOf<ReadBody>());
    }

    [Fact]
    public void Start_AcceptedHead_AsksForTheBodyWithTheJsonCap()
    {
        var rig = new SessionRig();
        rig.Send(new HttpRequestReceived(7, Heads.Of("POST", "/start", "", ("Host", rig.Loopback), ("Content-Type", "application/json"), ("X-Dg-Owner-Token", SessionRig.OwnerValue))));

        var read = Assert.Single(rig.EffectsOf<ReadBody>());

        Assert.Equal(7, read.RequestId);
        Assert.Equal(RepoPaths.ChatLimit("CHAT_MAX_ASSET_BYTES"), read.Cap);
        Assert.Equal(read.Cap, HttpRoutes.JsonBodyCap);
    }

    [Fact]
    public void Start_BodyOneByteOverTheCap_Answers413AndRegistersNothing()
    {
        var rig = new SessionRig();
        rig.Send(new HttpRequestReceived(7, Heads.Of("POST", "/start", "", ("Host", rig.Loopback), ("Content-Type", "application/json"), ("X-Dg-Owner-Token", SessionRig.OwnerValue))));

        rig.Send(HttpBodyRead.Over(7));

        var answer = rig.AnswerTo(7)!;
        Assert.Equal(413, answer.Status);
        Assert.Equal(0, answer.Body.Length);
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void Start_BodyInsideTheCap_IsNeverAnswered413()
    {
        var rig = new SessionRig();
        rig.Send(new HttpRequestReceived(7, Heads.Of("POST", "/start", "", ("Host", rig.Loopback), ("Content-Type", "application/json"), ("X-Dg-Owner-Token", SessionRig.OwnerValue))));

        rig.Send(HttpBodyRead.Bytes(7, "{}"u8.ToArray()));

        Assert.NotEqual(413, rig.AnswerTo(7)!.Status);
        Assert.Empty(rig.State.Http.Pending);
    }

    [Theory]
    [InlineData(null)]
    [InlineData("text/plain")]
    [InlineData("application/jsonx")]
    public void Start_ContentTypeThatIsNotJson_Answers415(string? contentType)
    {
        var rig = new SessionRig();
        var headers = contentType is null ? null : new Dictionary<string, string> { ["Content-Type"] = contentType };

        var answer = rig.Request("POST", "/start", "{}", headers, owner: true);

        Assert.Equal(415, answer.Status);
        Assert.Equal("Content-Type must be application/json", Text(answer));
        Assert.False(answer.NoSniff);
    }

    [Theory]
    [InlineData("application/json; charset=utf-8")]
    [InlineData(" application/json ;x=1")]
    public void Start_JsonContentTypeWithParameters_IsAccepted(string contentType)
    {
        var rig = new SessionRig();

        var answer = rig.Request(
            "POST",
            "/start",
            $$"""{"cwd":"{{SessionRig.Cwd}}"}""",
            new Dictionary<string, string> { ["Content-Type"] = contentType },
            owner: true
        );

        Assert.Equal(200, answer.Status);
    }

    [Theory]
    [InlineData("{", 400, "invalid JSON body")]
    [InlineData("", 400, "invalid JSON body")]
    [InlineData("null", 400, "body must be an object")]
    [InlineData("7", 400, "body must be an object")]
    [InlineData("\"text\"", 400, "body must be an object")]
    [InlineData("{}", 400, "cwd is required")]
    [InlineData("""{"cwd":"   "}""", 400, "cwd is required")]
    [InlineData("""{"cwd":5}""", 400, "cwd is required")]
    [InlineData("[]", 400, "cwd is required")]
    public void Start_BodyThatDoesNotParse_AnswersTheBunText(string body, int status, string text)
    {
        var rig = new SessionRig();

        var answer = rig.Post("/start", body);

        Assert.Equal(status, answer.Status);
        Assert.Equal(text, Text(answer));
        Assert.Empty(rig.EffectsOf<ResolveCwd>());
        Assert.Empty(rig.EffectsOf<SaveSession>());
    }

    [Fact]
    public void Start_AcceptedBody_AsksTheFileEffectToResolveTheCwdBeforeAnythingIsSaved()
    {
        var rig = new SessionRig();

        rig.Post("/start", """{"cwd":"/some/where"}""");

        var resolve = Assert.Single(rig.EffectsOf<ResolveCwd>());
        Assert.Equal("/some/where", resolve.Cwd);
        var order = rig.Effects.Select(effect => effect.GetType()).ToList();
        Assert.True(order.IndexOf(typeof(ResolveCwd)) < order.IndexOf(typeof(SaveSession)));
    }

    [Fact]
    public void Start_CwdThatDoesNotResolve_Answers400NamingTheCwdAndSavesNothing()
    {
        var rig = new SessionRig { Resolve = static _ => null };

        var answer = rig.Post("/start", """{"cwd":"/no/such/dir"}""");

        Assert.Equal(400, answer.Status);
        Assert.Equal("cwd does not resolve: /no/such/dir", Text(answer));
        Assert.Empty(rig.EffectsOf<SaveSession>());
        Assert.Equal(0, rig.State.Sessions.ActiveCount);
    }

    [Fact]
    public void Start_SaveSessionFails_Answers400WithTheCwdTextAndNeverAnswers200()
    {
        var rig = new SessionRig { FailStore = static effect => effect is SaveSession };

        var answer = rig.Post("/start", """{"cwd":"/work/repo"}""");

        Assert.Equal(400, answer.Status);
        Assert.Equal("cwd does not resolve: /work/repo", Text(answer));
        Assert.DoesNotContain(rig.EffectsOf<Respond>(), respond => respond.Response.Status == 200);
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void Start_TwoRequests_GetDifferentIdsTokensAndNamesFromTheirOwnRandomBlocks()
    {
        var rig = new SessionRig();

        var first = rig.StartSession();
        var second = rig.StartSession();

        Assert.NotEqual(first.SessionId, second.SessionId);
        Assert.NotEqual(first.Token.Reveal(), second.Token.Reveal());
        Assert.NotEqual(first.FriendlyName, second.FriendlyName);
        Assert.Equal(43, first.Token.Reveal().Length);
    }

    [Fact]
    public void Start_Accepted_RaisesAChangeSoPageSocketsCanLearnOfTheSession()
    {
        var rig = new SessionRig();

        var record = rig.StartSession();

        Assert.Contains(rig.EffectsOf<Raise>(), raise => raise.Message is SessionsChanged changed && changed.SessionId == record.SessionId);
    }

    [Fact]
    public void Start_WithAnyBodyMethodMismatch_IsNotARoute()
    {
        var rig = new SessionRig();

        Assert.Equal(404, rig.Request("GET", "/start", null, null, owner: true).Status);
        Assert.Equal(404, rig.Request("PUT", "/start", "{}", Json, owner: true).Status);
    }

    private static IReadOnlyDictionary<string, string> Merge(params (string Name, string Value)[] extra)
    {
        var map = new Dictionary<string, string>(Json, StringComparer.OrdinalIgnoreCase);
        foreach (var (name, value) in extra)
            map[name] = value;
        return map;
    }

    private const string Odd = "/w<k'\u00e9\ud83d\ude00\ud800x</script>\u0007\u2028\u007f\"\\\n\ude00\ud83dZ";
    private const string OddAsStringifyWritesIt =
        "\"/w<k'\u00e9\ud83d\ude00\\ud800x</script>\\u0007\u2028\u007f\\\"\\\\\\n\\ude00\\ud83dZ\"";

    private static string OddAsJsonEscapes =>
        "\"/w<k'\\u00e9\\ud83d\\ude00\\ud800x</script>\\u0007\\u2028\\u007f\\\"\\\\\\n\\ude00\\ud83dZ\"";

    [Fact]
    public void ReplyRecords_ToString_PrintsNoTokenOnlyTheRedactedHolder()
    {
        var token = new Secret("tok-SECRET-0123456789abcdef");
        var attached = new AttachedSession(4100, "id-1", token, "claude", "amber-otter");
        var local = new LocalSessionItem("id-1", token, "/w", "claude", "amber-otter");
        string[] printed =
        [
            new StartedReply(4100, "id-1", token, "claude", "amber-otter", false).ToString(),
            attached.ToString(),
            new AttachedReply([attached]).ToString(),
            new ExchangedReply(4100, "id-1", token, "claude", "amber-otter").ToString(),
            local.ToString(),
            new LocalSessionsReply([local]).ToString(),
        ];

        Assert.All(printed, text => Assert.DoesNotContain("SECRET", text, StringComparison.Ordinal));
        Assert.Contains("id-1", printed[0], StringComparison.Ordinal);
        Assert.Contains("id-1", printed[1], StringComparison.Ordinal);
    }

    [Fact]
    public void CodeReply_ToString_PrintsNoPageCode()
    {
        Assert.DoesNotContain("CODE-SECRET-0123456789", new CodeReply(new Secret("CODE-SECRET-0123456789")).ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void ChatExchangeRequest_ToString_PrintsNoPageCode()
    {
        Assert.DoesNotContain("CODE-SECRET-0123456789", new ChatExchangeRequest(new Secret("CODE-SECRET-0123456789")).ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void HttpJsonContext_UserTextWithMarkupQuotesControlsAndLoneSurrogates_SerializesAsJsonStringifyDoes()
    {
        var token = new Secret("tok-0123456789");
        var local = new LocalSessionsReply([new LocalSessionItem("id-1", token, Odd, "a<b", "amber-otter")]);
        var started = new StartedReply(4100, "id-1", token, Odd, "amber-otter", false);

        var localJson = Encoding.UTF8.GetString(JsonSerializer.SerializeToUtf8Bytes(local, HttpJsonContext.Default.LocalSessionsReply));
        var startedJson = Encoding.UTF8.GetString(JsonSerializer.SerializeToUtf8Bytes(started, HttpJsonContext.Default.StartedReply));

        Assert.Contains($"\"cwd\":{OddAsStringifyWritesIt}", localJson, StringComparison.Ordinal);
        Assert.Contains("\"agentIdentity\":\"a<b\"", localJson, StringComparison.Ordinal);
        Assert.Contains($"\"agentIdentity\":{OddAsStringifyWritesIt}", startedJson, StringComparison.Ordinal);
        Assert.DoesNotContain("\\u003c", localJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\\u0027", localJson, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("\\u00e9", localJson, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public void Start_AndSessionsLocal_CarryUserTextBackAsJsonStringifyWouldWriteIt()
    {
        var rig = new SessionRig();

        var started = rig.Post("/start", $$"""{"cwd":{{OddAsJsonEscapes}},"agentIdentity":{{OddAsJsonEscapes}}}""");

        Assert.Equal(200, started.Status);
        Assert.Contains($"\"agentIdentity\":{OddAsStringifyWritesIt}", Text(started), StringComparison.Ordinal);
        var id = SessionRig.Parse(started).GetProperty("sessionId").GetString()!;
        var local = rig.Get($"/sessions/local?session={id}");
        Assert.Contains($"\"cwd\":{OddAsStringifyWritesIt}", Text(local), StringComparison.Ordinal);
        Assert.Contains($"\"agentIdentity\":{OddAsStringifyWritesIt}", Text(local), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_MaxSessionsFromTheEnv_IsReadOnceAtStartAndLaterEnvChangesAreIgnored()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var run = ServeSessions.NewRun(env => env["DG_MAX_SESSIONS"] = "2");
        await run.WaitForPidFileAsync();
        run.Env["DG_MAX_SESSIONS"] = "1";

        await ServeSessions.StartAsync(run, run.Root, ct);
        await ServeSessions.StartAsync(run, run.Root, ct);
        var body = Encoding.UTF8.GetBytes($$"""{"cwd":"{{JsonEncodedText.Encode(run.Root)}}"}""");
        var third = await ServeSessions.RawAsync(run, StartHead(run, body.Length, owner: true), body, ct);

        Assert.Equal(429, third.Status);
        Assert.Equal("refused: daemon already holds the maximum of 2 active sessions", third.Text);
    }

    private static string StartHead(ServeRun run, long length, bool owner, string extra = "") =>
        $"POST /start HTTP/1.1\r\nHost: 127.0.0.1:{run.Port}\r\n"
        + (owner ? $"X-Dg-Owner-Token: {ServeSessions.OwnerOf(run)}\r\n" : "")
        + $"Content-Type: application/json\r\n{extra}Content-Length: {length}\r\nConnection: close";

    [Fact]
    public async Task Serve_StartBodyOneByteOverTheCap_Answers413OnTheRealRouteAndRegistersNothing()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var run = ServeSessions.NewRun();

        var reply = await ServeSessions.RawAsync(run, StartHead(run, HttpRoutes.JsonBodyCap + 1, owner: true), default, ct);

        Assert.Equal(413, reply.Status);
        Assert.Empty(reply.Body);
        Assert.Empty(await ServeSessions.ListLocalAsync(run, ct));
    }

    [Fact]
    public async Task Serve_StartBodyExactlyAtTheCap_IsReadAndAnsweredNormally()
    {
        var ct = TestContext.Current.CancellationToken;
        await using var run = ServeSessions.NewRun();
        var json = Encoding.UTF8.GetBytes($$"""{"cwd":"{{JsonEncodedText.Encode(run.Root)}}"}""");
        var body = new byte[HttpRoutes.JsonBodyCap];
        Array.Fill(body, (byte)' ');
        json.CopyTo(body, 0);

        var reply = await ServeSessions.RawAsync(run, StartHead(run, body.Length, owner: true), body, ct);

        Assert.Equal(200, reply.Status);
        Assert.Single(await ServeSessions.ListLocalAsync(run, ct));
    }

    public static TheoryData<string, int, string> RefusedBeforeTheBody() =>
        new()
        {
            { "origin", 400, "refused: /start accepts only local CLI callers" },
            { "no-owner", 401, "refused" },
            { "wrong-owner", 401, "refused" },
        };

    [Theory]
    [MemberData(nameof(RefusedBeforeTheBody))]
    public async Task Serve_StartRefusedByTheHeaders_AnswersWithoutWaitingForAnyBodyByte(string kind, int status, string text)
    {
        var ct = TestContext.Current.CancellationToken;
        await using var run = ServeSessions.NewRun();
        var head = kind switch
        {
            "origin" => StartHead(run, 100_000, owner: true, extra: "Origin: https://evil.example\r\n"),
            "no-owner" => StartHead(run, 100_000, owner: false),
            _ => StartHead(run, 100_000, owner: false, extra: "X-Dg-Owner-Token: not-the-owner-token-value\r\n"),
        };
        using var limit = CancellationTokenSource.CreateLinkedTokenSource(ct);
        limit.CancelAfter(TimeSpan.FromSeconds(10));

        var reply = await ServeSessions.RawAsync(run, head, default, limit.Token);

        Assert.Equal((status, text), (reply.Status, reply.Text));
        Assert.Empty(await ServeSessions.ListLocalAsync(run, ct));
    }
}
