using System.Text.Json;

namespace Dg.Daemon.Tests.Http;

public sealed class HttpRoutesTests
{
    private const int Port = 4100;
    private const string Refused = "refused: Host header is not the loopback authority";
    private static readonly string Loopback = TestStates.Loopback(Port);

    private static Respond Answer(ReducerHarness harness, long id) =>
        Assert.Single(harness.Effects.OfType<Respond>(), respond => respond.RequestId == id);

    private static JsonElement Body(Respond respond) => JsonDocument.Parse(respond.Response.Body).RootElement.Clone();

    private static ReducerHarness Fresh(string wsl = "n/a") => new(TestStates.Start(Port, wsl: wsl));

    [Theory]
    [InlineData("/healthz")]
    [InlineData("/health")]
    public void Health_LoopbackHostNoOrigin_AnswersWithTheFourIdentityFields(string path)
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, path, Loopback));

        var response = Answer(harness, 1).Response;
        var body = Body(Answer(harness, 1));
        Assert.Equal(200, response.Status);
        Assert.Equal(
            ["daemon", "daemonId", "instanceId", "protocolVersion"],
            body.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal)
        );
        Assert.Equal("dg-daemon", body.GetProperty("daemon").GetString());
        Assert.Equal(harness.State.Identity.InstanceId, body.GetProperty("instanceId").GetString());
        Assert.Equal(harness.State.Identity.DaemonId, body.GetProperty("daemonId").GetString());
        Assert.Equal(RepoPaths.ChatConstant("CHAT_PROTOCOL_VERSION"), body.GetProperty("protocolVersion").GetInt32());
    }

    [Fact]
    public void Health_JsonAnswer_CarriesNoSniffAndTheRefusalsDoNot()
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, "/healthz", Loopback));
        harness.Send(TestStates.Get(2, "/healthz", "evil.example:9999"));
        harness.Send(TestStates.Get(3, "/nope", "evil.example:9999"));
        harness.Send(TestStates.Get(4, "/nope", Loopback));

        Assert.True(Answer(harness, 1).Response.NoSniff);
        Assert.False(Answer(harness, 2).Response.NoSniff);
        Assert.False(Answer(harness, 3).Response.NoSniff);
        Assert.False(Answer(harness, 4).Response.NoSniff);
    }

    [Fact]
    public void Health_LegacyPath_GivesTheSameAnswerAsHealthz()
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, "/healthz", Loopback));
        harness.Send(TestStates.Get(2, "/health", Loopback));

        Assert.Equal(Answer(harness, 1).Response.Body.ToArray(), Answer(harness, 2).Response.Body.ToArray());
    }

    [Theory]
    [InlineData("/healthz")]
    [InlineData("/health")]
    public void Health_ForeignHost_Answers204BeforeAnyHostRefusal(string path)
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, path, "evil.example:9999"));

        Assert.Equal(204, Answer(harness, 1).Response.Status);
        Assert.Equal(0, Answer(harness, 1).Response.Body.Length);
    }

    [Theory]
    [InlineData("/healthz")]
    [InlineData("/health")]
    public void Health_BrowserOriginWithGoodHost_Answers204(string path)
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, path, Loopback, origin: "https://evil.example"));

        Assert.Equal(204, Answer(harness, 1).Response.Status);
    }

    [Theory]
    [InlineData("localhost")]
    [InlineData("LOCALHOST")]
    [InlineData("[::1]")]
    public void Health_LoopbackAliasHost_Answers200(string name)
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, "/healthz", $"{name}:{Port}"));

        Assert.Equal(200, Answer(harness, 1).Response.Status);
    }

    [Fact]
    public void Health_LoopbackNameOnWrongPort_Answers204()
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, "/healthz", TestStates.Loopback(Port + 1)));

        Assert.Equal(204, Answer(harness, 1).Response.Status);
    }

    [Theory]
    [InlineData("/status")]
    [InlineData("/other")]
    public void OtherPath_ForeignHost_Answers400WithTheRefusedText(string path)
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, path, "evil.example"));

        var response = Answer(harness, 1).Response;
        Assert.Equal(400, response.Status);
        Assert.Equal(Refused, System.Text.Encoding.UTF8.GetString(response.Body.Span));
    }

    [Fact]
    public void OtherPath_MissingHost_Answers400()
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, "/status", host: null));

        Assert.Equal(400, Answer(harness, 1).Response.Status);
    }

    [Fact]
    public void Get_UnknownPathWithLoopbackHost_Answers404()
    {
        var harness = Fresh();

        harness.Send(TestStates.Get(1, "/nope", Loopback));

        Assert.Equal(404, Answer(harness, 1).Response.Status);
    }

    [Fact]
    public void Status_LoopbackHost_GivesTheBunKeysWithInterimValues()
    {
        var harness = Fresh(wsl: "mirrored");

        harness.Send(TestStates.Get(1, "/status", Loopback));

        var body = Body(Answer(harness, 1));
        var versions = body.GetProperty("versions");
        Assert.Equal(200, Answer(harness, 1).Response.Status);
        Assert.Equal(
            [
                "boundPort", "daemon", "instanceId", "keySource", "lastError", "sessionCount", "version", "versions",
                "wslNetworkingMode",
            ],
            body.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal)
        );
        Assert.Equal(["extension", "package", "protocol", "userVersion"], versions.EnumerateObject().Select(p => p.Name).Order(StringComparer.Ordinal));
        Assert.Equal(Port, body.GetProperty("boundPort").GetInt32());
        Assert.Equal("dg-daemon", body.GetProperty("daemon").GetString());
        Assert.Equal(harness.State.Identity.InstanceId, body.GetProperty("instanceId").GetString());
        Assert.Equal("unavailable (no key store open)", body.GetProperty("keySource").GetString());
        Assert.Equal(JsonValueKind.Null, body.GetProperty("lastError").ValueKind);
        Assert.Equal(0, body.GetProperty("sessionCount").GetInt32());
        Assert.Equal("mirrored", body.GetProperty("wslNetworkingMode").GetString());
        Assert.Equal(0, versions.GetProperty("userVersion").GetInt32());
        Assert.Equal(JsonValueKind.Null, versions.GetProperty("extension").ValueKind);
        Assert.Equal(RepoPaths.ChatConstant("CHAT_PROTOCOL_VERSION"), versions.GetProperty("protocol").GetInt32());
        Assert.Equal(RepoPaths.StatusPackageVersion(), versions.GetProperty("package").GetString());
        Assert.Equal(RepoPaths.StatusPackageVersion(), body.GetProperty("version").GetString());
    }

    [Fact]
    public void Status_PinnedExtensionPeersWithVersions_ReportsTheVersionOfTheLastOneAsBunDoes()
    {
        const string Pinned = "chrome-extension://pinned";
        var start = TestStates.Start(Port);
        var sockets = start.Sockets
            .Put(new Dg.Daemon.Sockets.ConnectionRecord { SocketId = 1, Kind = Dg.Daemon.Sockets.SocketKind.Ws, Origin = Pinned, ExtensionVersion = "1.9.2" })
            .Put(new Dg.Daemon.Sockets.ConnectionRecord { SocketId = 2, Kind = Dg.Daemon.Sockets.SocketKind.Ws, Origin = Pinned, ExtensionVersion = "1.9.3" })
            .Put(new Dg.Daemon.Sockets.ConnectionRecord { SocketId = 3, Kind = Dg.Daemon.Sockets.SocketKind.Ws, Origin = "chrome-extension://other", ExtensionVersion = "0.0.1" })
            .Put(new Dg.Daemon.Sockets.ConnectionRecord { SocketId = 4, Kind = Dg.Daemon.Sockets.SocketKind.Ws, Origin = Pinned, LocalPage = true, ExtensionVersion = "0.0.2" });
        var harness = new ReducerHarness(start with { Sockets = sockets }) { Facts = new MessageFacts(TestStates.Epoch) { PinnedOrigin = Pinned } };

        harness.Send(TestStates.Get(1, "/status", Loopback));

        Assert.Equal("1.9.3", Body(Answer(harness, 1)).GetProperty("versions").GetProperty("extension").GetString());
    }

    [Fact]
    public void Status_ExtensionPeerWithNoPinnedOrigin_ReportsNoExtensionVersion()
    {
        var start = TestStates.Start(Port);
        var sockets = start.Sockets.Put(new Dg.Daemon.Sockets.ConnectionRecord { SocketId = 1, Kind = Dg.Daemon.Sockets.SocketKind.Ws, Origin = "chrome-extension://a", ExtensionVersion = "1.9.3" });
        var harness = new ReducerHarness(start with { Sockets = sockets });

        harness.Send(TestStates.Get(1, "/status", Loopback));

        Assert.Equal(JsonValueKind.Null, Body(Answer(harness, 1)).GetProperty("versions").GetProperty("extension").ValueKind);
    }

    [Fact]
    public void Post_ForeignHost_IsRefusedAndNoBodyReadIsRequested()
    {
        var harness = Fresh();

        harness.Send(TestStates.Request(1, "POST", "/start", "evil.example"));

        Assert.Equal(400, Answer(harness, 1).Response.Status);
        Assert.DoesNotContain(harness.Effects, effect => effect is ReadBody);
        Assert.False(harness.State.Http.Pending.ContainsKey(1));
    }

    [Fact]
    public void ClientAbort_ForARequestThatIsNotPending_ChangesNothing()
    {
        var harness = Fresh();
        var before = harness.State;

        harness.Send(new HttpClientAborted(77));

        Assert.True(StructuralComparer.AreEqual(before, harness.State));
        Assert.Empty(harness.Effects);
    }

    private const long BodyCap = 16;

    private static readonly IReadOnlyList<HttpRoute> BodyTable =
    [
        .. HttpRoutes.Table,
        new(RouteId.Status, "POST", "/probe", BodyCap: BodyCap),
    ];

    private static ReducerHarness WithBodyRoute() =>
        new(
            TestStates.Start(Port),
            (state, message, facts) =>
                message is HttpRequestReceived received
                    ? HttpReducer.Route(state, received.RequestId, received.Head, facts, BodyTable)
                    : RootReducer.Reduce(state, message, facts)
        );

    [Fact]
    public void BodyRoute_LoopbackHost_EmitsReadBodyWithTheCapAndKeepsThePendingRecordWithoutAnswering()
    {
        var harness = WithBodyRoute();

        harness.Send(TestStates.Request(5, "POST", "/probe", Loopback));

        Assert.Equal([new ReadBody(5, BodyCap)], harness.Effects.OfType<ReadBody>());
        Assert.DoesNotContain(harness.Effects, effect => effect is Respond);
        Assert.Equal(BodyCap, harness.State.Http.Pending[5].Cap);
    }

    [Fact]
    public void BodyRoute_ForeignHost_IsRefusedWithNoReadBodyAndNoPendingRecord()
    {
        var harness = WithBodyRoute();

        harness.Send(TestStates.Request(5, "POST", "/probe", "evil.example"));

        Assert.Equal(400, Answer(harness, 5).Response.Status);
        Assert.DoesNotContain(harness.Effects, effect => effect is ReadBody);
        Assert.Empty(harness.State.Http.Pending);
    }

    [Fact]
    public void BodyRoute_WrongMethod_IsNotFoundWithNoReadBody()
    {
        var harness = WithBodyRoute();

        harness.Send(TestStates.Request(5, "GET", "/probe", Loopback));

        Assert.Equal(404, Answer(harness, 5).Response.Status);
        Assert.DoesNotContain(harness.Effects, effect => effect is ReadBody);
    }

    [Fact]
    public void BodyRead_TooLargeForAPendingRequest_AnswersTheBunPayloadTooLargeStatusWithAnEmptyBodyAndClearsIt()
    {
        var harness = WithBodyRoute();
        harness.Send(TestStates.Request(5, "POST", "/probe", Loopback));

        harness.Send(HttpBodyRead.Over(5));

        var response = Answer(harness, 5).Response;
        Assert.Equal(413, response.Status);
        Assert.Equal(0, response.Body.Length);
        Assert.Empty(harness.State.Http.Pending);
    }

    [Fact]
    public void BodyRead_BytesForAPendingRequest_AnswersThePlaceholderInternalErrorOnceAndClearsIt()
    {
        var harness = WithBodyRoute();
        harness.Send(TestStates.Request(5, "POST", "/probe", Loopback));

        harness.Send(HttpBodyRead.Bytes(5, new byte[BodyCap]));

        var sent = Assert.Single(harness.Effects.OfType<Respond>());
        Assert.Equal(5, sent.RequestId);
        Assert.Equal(500, sent.Response.Status);
        Assert.Equal("text/plain; charset=utf-8", sent.Response.ContentType);
        Assert.Equal("internal error", System.Text.Encoding.UTF8.GetString(sent.Response.Body.Span));
        Assert.True(sent.Response.NoSniff);
        Assert.Empty(harness.State.Http.Pending);
    }

    [Fact]
    public void BodyRead_ForARequestThatIsNotPending_ChangesNothingAndAnswersNothing()
    {
        var harness = WithBodyRoute();
        var before = harness.State;

        harness.Send(HttpBodyRead.Over(99));

        Assert.True(StructuralComparer.AreEqual(before, harness.State));
        Assert.DoesNotContain(harness.Effects, effect => effect is Respond);
    }

    [Fact]
    public void ClientAbort_ForAPendingRequest_RemovesItAndALateBodyAnswerIsDropped()
    {
        var harness = WithBodyRoute();
        harness.Send(TestStates.Request(5, "POST", "/probe", Loopback));
        harness.Send(TestStates.Request(6, "POST", "/probe", Loopback));

        harness.Send(new HttpClientAborted(5));
        harness.Send(HttpBodyRead.Over(5));

        Assert.Equal([6L], harness.State.Http.Pending.Keys);
        Assert.DoesNotContain(harness.Effects, effect => effect is Respond);
    }

    [Fact]
    public void ReadBodyFailure_ForAPendingRequest_AnswersTheInternalErrorOnceAndClearsIt()
    {
        var harness = WithBodyRoute();
        harness.Send(TestStates.Request(5, "POST", "/probe", Loopback));

        harness.Send(new EffectFailed(new ReadBody(5, BodyCap), "socket reset"));

        var response = Answer(harness, 5).Response;
        Assert.Equal(DaemonResponse.InternalError.Status, response.Status);
        Assert.Empty(harness.State.Http.Pending);
    }

    [Fact]
    public void ReadBodyFailure_ForARequestThatIsNotPending_AnswersNothing()
    {
        var harness = WithBodyRoute();

        harness.Send(new EffectFailed(new ReadBody(42, BodyCap), "socket reset"));

        Assert.Empty(harness.Effects);
    }

    [Fact]
    public void JsonBodyCap_IsTheChatMaxAssetBytesOfTheBunServer()
    {
        Assert.Equal(RepoPaths.ChatConstant("CHAT_MAX_ASSET_BYTES"), HttpRoutes.JsonBodyCap);
    }
}
