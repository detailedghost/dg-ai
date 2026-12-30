using Dg.Daemon.Sessions;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class ConnectHandshakeTests
{
    private static string Dir(string kind) => RepoPaths.Combine("pkg", "common", "fixtures", "relay", "connect", kind);

    public static TheoryData<string> Valid() => Names("valid");

    public static TheoryData<string> Invalid() => Names("invalid");

    private static TheoryData<string> Names(string kind)
    {
        var data = new TheoryData<string>();
        if (!Directory.Exists(Dir(kind)))
            return data;
        foreach (var path in Directory.GetFiles(Dir(kind), "*.json").Order(StringComparer.Ordinal))
            data.Add(Path.GetFileNameWithoutExtension(path));
        return data;
    }

    private static JsValue Fixture(string kind, string name) => JsJson.Parse(File.ReadAllBytes(Path.Combine(Dir(kind), $"{name}.json")));

    [Theory]
    [MemberData(nameof(Valid))]
    public void IsConnectHandshake_ValidFixture_IsAccepted(string name)
    {
        var fixture = Fixture("valid", name);

        Assert.Equal("connect-handshake", fixture.Text("validator"));
        Assert.True(ConnectFrame.IsConnectHandshake(fixture.At("frame")));
    }

    [Theory]
    [MemberData(nameof(Invalid))]
    public void IsConnectHandshake_InvalidFixture_FallsThroughToTheValidatorAndTextTheFixtureNames(string name)
    {
        var fixture = Fixture("invalid", name);
        var then = fixture.At("then");

        Assert.False(ConnectFrame.IsConnectHandshake(fixture.At("frame")));
        Assert.Equal("chat-frame", then.Text("validator"));
        var result = ChatFrame.Validate(fixture.At("frame"));
        Assert.False(result.IsOk);
        Assert.Equal(then.Text("error"), result.Error);
    }

    [Fact]
    public void Fixtures_HoldEveryRequiredEdgeRow()
    {
        string[] valid =
        [
            "connect-minimal", "connect-extension-version", "connect-empty-extension-version", "connect-non-integer-protocol-version",
            "connect-pw-ext-verbs-64", "connect-pw-ext-verb-32-chars", "connect-pw-ext-verbs-empty-list",
        ];
        string[] invalid =
        [
            "connect-pw-ext-verbs-null", "connect-pw-ext-verbs-65", "connect-pw-ext-verb-33-chars", "connect-missing-token", "connect-missing-session-id",
            "connect-protocol-version-string", "connect-extension-version-number", "connect-pw-ext-verb-not-string", "connect-pw-ext-verbs-object",
        ];

        foreach (var name in valid)
            Assert.True(File.Exists(Path.Combine(Dir("valid"), $"{name}.json")), name);
        foreach (var name in invalid)
            Assert.True(File.Exists(Path.Combine(Dir("invalid"), $"{name}.json")), name);
    }

    [Fact]
    public void Read_NonIntegerProtocolVersion_KeepsTheFraction()
    {
        var handshake = ConnectFrame.Read(Fixture("valid", "connect-non-integer-protocol-version").At("frame"));

        Assert.Equal(1.5, handshake.ProtocolVersion);
    }

    [Fact]
    public void Read_PwExtVerbsOfSixtyFour_KeepsAllOfThem()
    {
        var handshake = ConnectFrame.Read(Fixture("valid", "connect-pw-ext-verbs-64").At("frame"));

        Assert.Equal(64, handshake.PwExtVerbs!.Count);
    }

    private static JsonObject Connect(SessionRecord session, string? extensionVersion = null, JsonNode? verbs = null, int protocolVersion = 1, string? token = null)
    {
        var frame = new JsonObject
        {
            ["type"] = "connect",
            ["sessionId"] = session.SessionId,
            ["token"] = token ?? session.Token.Reveal(),
            ["protocolVersion"] = protocolVersion,
        };
        if (extensionVersion is not null)
            frame["extensionVersion"] = extensionVersion;
        if (verbs is not null)
            frame["pwExtVerbs"] = verbs;
        return frame;
    }

    [Fact]
    public void Handshake_WithAGoodToken_StoresTheCapabilityExtensionVersionAndVerbsAndAnswersSessionList()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var other = rig.Rig.StartSession();
        rig.Rig.PwPhi = null;
        var id = rig.Open();

        rig.Frame(id, Connect(session, "1.2.3", new JsonArray("snapshot", "click")));

        var record = rig.State.Sockets.Get(id)!;
        Assert.True(record.HasCapability(session.SessionId));
        Assert.Equal("1.2.3", record.ExtensionVersion);
        Assert.Equal(["snapshot", "click"], record.PwExtVerbs);
        var list = Assert.Single(rig.Sent(id));
        Assert.Equal("session-list", list.GetProperty("type").GetString());
        Assert.Equal(session.SessionId, list.GetProperty("sessionId").GetString());
        Assert.Equal(1, list.GetProperty("protocolVersion").GetInt32());
        Assert.Equal([session.SessionId, other.SessionId], list.GetProperty("sessions").EnumerateArray().Select(item => item.GetProperty("sessionId").GetString()));
        Assert.Equal(["idle", "idle"], list.GetProperty("sessions").EnumerateArray().Select(item => item.GetProperty("presence").GetString()));
    }

    [Fact]
    public void Handshake_WithAnEmptyExtensionVersion_IsAcceptedAndDoesNotStoreIt()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        rig.Rig.PwPhi = null;
        var id = rig.Open();

        rig.Frame(id, Connect(session, ""));

        Assert.Null(rig.State.Sockets.Get(id)!.ExtensionVersion);
        Assert.Equal("session-list", Assert.Single(rig.Sent(id)).GetProperty("type").GetString());
    }

    [Fact]
    public void Handshake_WithoutPwExtVerbs_LeavesTheVerbsUnset()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.Open();

        rig.Frame(id, Connect(session));

        Assert.Null(rig.State.Sockets.Get(id)!.PwExtVerbs);
    }

    [Fact]
    public void Handshake_WithAnotherProtocolVersion_AnswersTheMismatchErrorAndCountsInvalid()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.Open();

        rig.Frame(id, Connect(session, protocolVersion: 2));

        var error = Assert.Single(rig.Sent(id));
        Assert.Equal("protocol version mismatch: daemon expects 1, frame declared 2", error.GetProperty("message").GetString());
        Assert.False(error.TryGetProperty("code", out _));
        Assert.Equal(1, rig.State.Sockets.Get(id)!.InvalidFrames);
        Assert.Empty(rig.State.Sockets.Get(id)!.Capabilities);
    }

    [Fact]
    public void Handshake_WithANonIntegerProtocolVersion_PassesTheGuardAndFailsTheVersionCheck()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.Open();
        var frame = Connect(session);
        frame["protocolVersion"] = 1.5;

        rig.Frame(id, frame);

        Assert.Equal("protocol version mismatch: daemon expects 1, frame declared 1.5", Assert.Single(rig.Sent(id)).GetProperty("message").GetString());
    }

    [Fact]
    public void Handshake_WithABadToken_AnswersInvalidSessionAndNeverEchoesTheToken()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.Open();

        rig.Frame(id, Connect(session, token: "not-the-real-token"));

        var error = Assert.Single(rig.Sent(id));
        Assert.Equal("invalid-session", error.GetProperty("code").GetString());
        Assert.Equal("connect handshake presented an invalid or closed session capability", error.GetProperty("message").GetString());
        Assert.Equal(session.SessionId, error.GetProperty("sessionId").GetString());
        Assert.DoesNotContain("not-the-real-token", error.GetRawText(), StringComparison.Ordinal);
        Assert.Equal(1, rig.State.Sockets.Get(id)!.InvalidFrames);
        Assert.Empty(rig.State.Sockets.Get(id)!.Capabilities);
    }

    [Fact]
    public void Handshake_WithAClosedSession_AnswersInvalidSession()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        rig.Rig.Send(new Dg.Daemon.Sessions.CloseSession(session.SessionId, Dg.Daemon.Sessions.CloseReason.Cli));
        var id = rig.Open();

        rig.Frame(id, Connect(session));

        Assert.Equal("invalid-session", rig.Sent(id).Last().GetProperty("code").GetString());
    }

    [Fact]
    public void Handshake_OverAWsSocketWithAnOrigin_PinsTheOriginBeforeTheSessionListLeaves()
    {
        using var rig = new SocketRig(pinned: null);
        var session = rig.Rig.StartSession();
        var id = rig.Open(origin: "moz-extension://abc-123");
        rig.Rig.Clear();

        rig.Frame(id, Connect(session));

        var effects = rig.Rig.Effects.ToList();
        var sent = effects.FindIndex(effect => effect is SendFrame);
        var pin = effects.FindIndex(effect => effect is PinOrigin);
        Assert.True(pin >= 0 && sent > pin);
        Assert.Equal("moz-extension://abc-123", ((PinOrigin)effects[pin]).Origin);
    }

    [Fact]
    public void Handshake_OverACliSocketOrALocalPage_PinsNothing()
    {
        using var rig = new SocketRig(pinned: null);
        var session = rig.Rig.StartSession();
        var cli = rig.Open(SocketKind.Cli, null);
        var page = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);

        rig.Frame(cli, Connect(session));
        rig.Frame(page, Connect(session));

        Assert.Empty(rig.Rig.EffectsOf<PinOrigin>());
    }

    [Fact]
    public void Handshake_WhenTheTokenIsBad_PinsNothing()
    {
        using var rig = new SocketRig(pinned: null);
        var session = rig.Rig.StartSession();
        var id = rig.Open(origin: "moz-extension://abc-123");

        rig.Frame(id, Connect(session, token: "bad"));

        Assert.Empty(rig.Rig.EffectsOf<PinOrigin>());
    }

    [Fact]
    public void Handshake_WithPwExtVerbsNull_IsNotAHandshakeAndGetsTheChatFrameValidatorText()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.Open();
        var frame = Connect(session);
        frame["pwExtVerbs"] = null;

        rig.Frame(id, frame);

        var error = Assert.Single(rig.Sent(id));
        Assert.Equal("chat frame.type must be one of the ratified discriminants, got connect", error.GetProperty("message").GetString());
        Assert.Equal(session.SessionId, error.GetProperty("sessionId").GetString());
        Assert.Empty(rig.State.Sockets.Get(id)!.Capabilities);
    }
}
