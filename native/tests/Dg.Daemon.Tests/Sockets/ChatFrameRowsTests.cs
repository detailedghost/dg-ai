using Dg.Daemon.Wire;
using System.Text;
using System.Text.Json.Nodes;
using Dg.Daemon.Assets;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sockets;

public sealed class ChatFrameRowsTests
{
    private static JsonObject UserMessage(SessionRecord session, string id, string body) =>
        SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = id, ["body"] = body });

    [Fact]
    public void UserMessage_FromAnAuthorizedPage_IsStoredAsAUserRowAndAcked()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, UserMessage(session, "m-1", "hello"));

        var stored = Assert.Single(rig.Store.PeekAll(session.SessionId));
        Assert.Equal(("m-1", "user", "hello"), (stored.Id, stored.Role, stored.Body));
        var ack = rig.Sent(page).Last();
        Assert.Equal("ack", ack.GetProperty("type").GetString());
        Assert.Equal("m-1", ack.GetProperty("messageId").GetString());
        Assert.Equal(session.SessionId, ack.GetProperty("sessionId").GetString());
        Assert.Equal(1, ack.GetProperty("protocolVersion").GetInt32());
    }

    [Fact]
    public void UserMessage_AtTheBodyLimit_IsStored_AndOneByteOverGetsTheByteCountError()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, UserMessage(session, "m-1", new string('a', ChatFormat.MaxMessageBodyBytes)));
        rig.Frame(page, UserMessage(session, "m-2", new string('a', ChatFormat.MaxMessageBodyBytes + 1)));

        Assert.Equal(["m-1"], rig.Store.PeekAll(session.SessionId).Select(message => message.Id));
        var error = rig.Sent(page).Last();
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal(
            $"user-message body of {ChatFormat.MaxMessageBodyBytes + 1} bytes exceeds CHAT_MAX_MESSAGE_BODY_BYTES ({ChatFormat.MaxMessageBodyBytes})",
            error.GetProperty("message").GetString()
        );
    }

    [Fact]
    public void UserMessage_BodyLimitCountsUtf8BytesAndNotCharacters()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var body = new string('€', (ChatFormat.MaxMessageBodyBytes / 3) + 1);

        rig.Frame(page, UserMessage(session, "m-1", body));

        Assert.Empty(rig.Store.PeekAll(session.SessionId));
        Assert.Contains($"{Encoding.UTF8.GetByteCount(body)} bytes", rig.Sent(page).Last().GetProperty("message").GetString(), StringComparison.Ordinal);
    }

    [Fact]
    public void UserMessage_WithAWrongToken_IsRefusedAsNotAuthorizedAndStoresNothing()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var frame = UserMessage(session, "m-1", "hello");
        frame["token"] = "wrong";

        rig.Frame(page, frame);

        Assert.Empty(rig.Store.PeekAll(session.SessionId));
        Assert.Equal($"session {session.SessionId} is not authorized for this frame", rig.Sent(page).Last().GetProperty("message").GetString());
    }

    [Fact]
    public void Frame_WithAnotherProtocolVersion_GetsTheMismatchTextAndAnUnknownTypeGetsADifferentText()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var mismatch = UserMessage(session, "m-1", "x");
        mismatch["protocolVersion"] = 2;

        rig.Frame(page, mismatch);
        rig.Frame(page, SocketRig.Chat("nope", session));

        var texts = rig.Sent(page).Skip(1).Select(frame => frame.GetProperty("message").GetString()).ToList();
        Assert.Equal("protocol version mismatch: daemon expects 1, frame declared 2", texts[0]);
        Assert.Equal("chat frame.type must be one of the ratified discriminants, got nope", texts[1]);
    }

    [Fact]
    public void Keepalive_GetsNoReplyAndNoClose()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var before = rig.Sent(page).Count;

        rig.Frame(page, SocketRig.Chat("keepalive", session));

        Assert.Equal(before, rig.Sent(page).Count);
        Assert.Empty(rig.Closes(page));
    }

    [Fact]
    public void Keepalive_DoesNotRefreshTheSessionActivityWhileAnyOtherFrameDoes()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var touched = rig.Rig.Messages.OfType<SessionTouched>().Count();

        rig.Frame(page, SocketRig.Chat("keepalive", session));
        Assert.Equal(touched, rig.Rig.Messages.OfType<SessionTouched>().Count());
        rig.Frame(page, SocketRig.Chat("history-request", session));

        Assert.Contains(rig.Rig.Messages.OfType<SessionTouched>(), message => message.SessionId == session.SessionId);
    }

    [Fact]
    public void SessionDisconnect_OnAWsSocket_DeletesTheCapabilityAndAnswersSessionDisconnected()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("session-disconnect", session));

        Assert.Equal("session-disconnected", rig.Sent(page).Last().GetProperty("type").GetString());
        Assert.False(rig.State.Sockets.Get(page)!.HasCapability(session.SessionId));
        rig.Frame(page, UserMessage(session, "m-1", "x"));
        Assert.Equal($"session {session.SessionId} is not authorized for this frame", rig.Sent(page).Last().GetProperty("message").GetString());
    }

    [Fact]
    public void SessionDisconnect_OnACliSocket_IsRefusedAndKeepsTheCapability()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var cli = rig.Open(SocketKind.Cli, null);
        rig.Connect(cli, session);

        rig.Frame(cli, SocketRig.Chat("session-disconnect", session));

        Assert.Equal("session-disconnect is accepted only on the extension socket", rig.Sent(cli).Last().GetProperty("message").GetString());
        Assert.True(rig.State.Sockets.Get(cli)!.HasCapability(session.SessionId));
    }

    [Fact]
    public void SessionClose_FromAPage_ClosesTheSessionWithReasonCanvasAndAnnouncesIt()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var extension = rig.OpenExtension();

        rig.Frame(page, SocketRig.Chat("session-close", session));

        Assert.Contains(rig.Rig.Messages.OfType<CloseSession>(), close => close.SessionId == session.SessionId && close.Reason == CloseReason.Canvas);
        Assert.Equal(SessionState.Closed, rig.State.Sessions.Get(session.SessionId)!.State);
        Assert.Equal(1, rig.CountOf(page, "session-closed"));
        Assert.Equal(1, rig.CountOf(extension, "session-closed"));
    }

    [Fact]
    public void SessionClose_FromACliSocket_ClosesTheSessionWithReasonCli()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var cli = rig.Open(SocketKind.Cli, null);
        rig.Connect(cli, session);

        rig.Frame(cli, SocketRig.Chat("session-close", session));

        Assert.Contains(rig.Rig.Messages.OfType<CloseSession>(), close => close.SessionId == session.SessionId && close.Reason == CloseReason.Cli);
    }

    [Fact]
    public void ConfigGet_WithAnUnknownKey_AnswersTheUnknownConfigKeyError()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("config-get", session, new JsonObject { ["key"] = "nope" }));

        var result = rig.Sent(page).Last();
        Assert.Equal("config-result", result.GetProperty("type").GetString());
        Assert.Equal("nope", result.GetProperty("key").GetString());
        Assert.Equal("unknown config key \"nope\"", result.GetProperty("error").GetString());
    }

    [Fact]
    public void ConfigSet_FromAPageSocket_IsRefusedBeforeTheKeyIsLookedAt()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("config-set", session, new JsonObject { ["key"] = "nope", ["value"] = "x" }));

        Assert.Equal("config-set is accepted only on the extension socket", rig.Sent(page).Last().GetProperty("error").GetString());
    }

    [Fact]
    public void ConfigGet_ForTheAssetDirectoryKey_ReadsTheSettingThroughAnEffect()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);

        rig.Frame(extension, SocketRig.Chat("config-get", session, new JsonObject { ["key"] = "assetDirectory" }));

        Assert.Equal(new ReadAssetDirectory(extension, session.SessionId), rig.Rig.Effects.OfType<ReadAssetDirectory>().Single());
    }

    [Fact]
    public void ConfigSet_ForTheAssetDirectoryKey_WritesTheSettingThroughAnEffect()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);

        rig.Frame(extension, SocketRig.Chat("config-set", session, new JsonObject { ["key"] = "assetDirectory", ["value"] = "/tmp/assets" }));

        Assert.Equal(new SetAssetDirectory(extension, session.SessionId, "/tmp/assets"), rig.Rig.Effects.OfType<SetAssetDirectory>().Single());
    }

    public static TheoryData<JsonNode> EmptyOrNonString() => [JsonValue.Create(""), JsonValue.Create(7)];

    [Theory]
    [MemberData(nameof(EmptyOrNonString))]
    public void ConfigSet_ForTheAssetDirectoryKey_WithAnEmptyOrNonStringValue_AnswersTheBunError(JsonNode value)
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);

        rig.Frame(
            extension,
            SocketRig.Chat("config-set", session, new JsonObject { ["key"] = "assetDirectory", ["value"] = value.DeepClone() })
        );

        Assert.Equal("assetDirectory value must be a non-empty string", rig.Sent(extension).Last().GetProperty("error").GetString());
        Assert.Empty(rig.Rig.Effects.OfType<SetAssetDirectory>());
    }

    [Fact]
    public void SessionCreate_OverAWsSocket_IsRefusedWithTheAgentConnectionText()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Frame(page, SocketRig.Chat("session-create", session, new JsonObject { ["role"] = "agent" }));

        Assert.Equal("session-create: only an agent connection may create sessions", rig.Sent(page).Last().GetProperty("message").GetString());
    }

    [Fact]
    public void SessionCreate_OverACliSocket_RepliesSessionPendingAndAdoptsOnEveryExtensionPeer()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var cli = rig.Open(SocketKind.Cli, null);
        rig.Connect(cli, session);
        var extension = rig.OpenExtension();
        var stale = rig.Open(origin: "moz-extension://old");

        rig.Frame(cli, SocketRig.Chat("session-create", session, new JsonObject { ["role"] = "agent" }));

        var pending = rig.Sent(cli).Last();
        Assert.Equal("session-pending", pending.GetProperty("type").GetString());
        Assert.Equal(session.SessionId, pending.GetProperty("sessionId").GetString());
        var created = pending.GetProperty("newSession");
        Assert.Equal(2, rig.State.Sessions.ActiveCount);
        Assert.True(rig.State.Sockets.Get(cli)!.HasCapability(created.GetProperty("sessionId").GetString()!));
        var adopt = rig.Sent(extension).Last();
        Assert.Equal("session-adopt", adopt.GetProperty("type").GetString());
        Assert.Equal(created.GetProperty("sessionId").GetString(), adopt.GetProperty("bootstrap").GetProperty("sessionId").GetString());
        Assert.Equal(created.GetProperty("token").GetString(), adopt.GetProperty("bootstrap").GetProperty("token").GetString());
        Assert.Equal(0, rig.CountOf(stale, "session-adopt"));
    }

    [Fact]
    public void SessionCreate_WhenTheFolderNoLongerResolves_AnswersTheCwdError()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var cli = rig.Open(SocketKind.Cli, null);
        rig.Connect(cli, session);
        rig.Rig.Resolve = static _ => null;

        rig.Frame(cli, SocketRig.Chat("session-create", session, new JsonObject { ["role"] = "agent" }));

        Assert.Equal("session-create: cwd does not resolve", rig.Sent(cli).Last().GetProperty("message").GetString());
        Assert.Equal(1, rig.State.Sessions.ActiveCount);
    }

    [Theory]
    [InlineData("command-invocation", 17)]
    [InlineData("overwatch-open-result", 17)]
    public void FrameOfALaterSlice_GetsTheNotActionableInboundErrorAndNoClose(string type, int slice)
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);
        Assert.InRange(slice, 9, 17);

        rig.Frame(extension, SocketRig.Chat(type, session));

        var error = rig.Sent(extension).Last();
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal($"frame type \"{type}\" is not actionable inbound", error.GetProperty("message").GetString());
        Assert.Empty(rig.Closes(extension));
    }

    [Fact]
    public void LaterSliceFrameRows_AreTheOnesTheFixtureMarksWithAPendingSlice()
    {
        var scenario = WsTranscripts.Find("frames", "later-slice-frames");
        var marked = scenario
            .GetProperty("steps")
            .EnumerateArray()
            .Where(step => step.GetProperty("op").GetString() == "send" && step.TryGetProperty("pendingSlice", out _))
            .Select(step => step.GetProperty("frame").GetProperty("type").GetString())
            .Order(StringComparer.Ordinal)
            .ToList();

        Assert.Equal(
            new[] { "command-invocation", "overwatch-open-result" },
            marked
        );
    }
}
