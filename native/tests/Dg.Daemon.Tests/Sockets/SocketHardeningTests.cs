using System.Text;
using System.Text.Json.Nodes;
using Dg.Daemon.Http;
using Dg.Daemon.Log;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Dg.Daemon.Sockets;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class SocketHardeningTests
{
    [Fact]
    public void Handshake_WhenPinningTheOriginFails_ClosesThatSocketWith1011InternalError()
    {
        using var rig = new SocketRig(pinned: null);
        var session = rig.Rig.StartSession();
        var id = rig.Open(origin: SocketRig.ExtensionOrigin);
        rig.Rig.Fail = effect => effect is PinOrigin;

        rig.Connect(id, session);

        var close = Assert.Single(rig.Closes(id));
        Assert.Equal((1011, "internal error"), (close.Code, close.Reason));
    }

    [Fact]
    public void Handshake_PinEffect_NamesTheSocketThatConnected()
    {
        using var rig = new SocketRig(pinned: null);
        var session = rig.Rig.StartSession();
        var id = rig.Open(origin: SocketRig.ExtensionOrigin);

        rig.Connect(id, session);

        Assert.Equal(id, Assert.Single(rig.Rig.EffectsOf<PinOrigin>()).SocketId);
    }

    [Fact]
    public void Payload_BinaryFrameWhoseWireSizeIsOverTheLimit_IsMeasuredByItsWireBytes()
    {
        using var rig = new SocketRig();
        var id = rig.Open();
        var wireBytes = ChatFormat.MaxPayloadBytes + 1;

        rig.Rig.Send(new SocketFrameReceived(id, "{}"u8.ToArray(), wireBytes));

        var message = Assert.Single(rig.Sent(id)).GetProperty("message").GetString();
        Assert.Equal($"payload of {wireBytes} bytes exceeds CHAT_MAX_PAYLOAD_BYTES ({ChatFormat.MaxPayloadBytes})", message);
        Assert.Equal(1, rig.State.Sockets.Get(id)!.InvalidFrames);
    }

    [Fact]
    public void Payload_FrameWhoseDecodedTextGrewPastTheLimit_IsAcceptedWhenItsWireSizeFits()
    {
        using var rig = new SocketRig();
        var id = rig.Open();
        var grown = Encoding.UTF8.GetBytes("{}" + new string('�', ChatFormat.MaxPayloadBytes / 3));

        rig.Rig.Send(new SocketFrameReceived(id, grown, ChatFormat.MaxPayloadBytes));

        Assert.DoesNotContain(rig.Sent(id), error => error.GetProperty("message").GetString()!.StartsWith("payload of", StringComparison.Ordinal));
    }

    [Fact]
    public void SessionClosed_WhenTheStalePinCannotBeRewritten_TreatsThePinAsAbsent()
    {
        using var home = new StoreHome();
        using var logs = new RuntimeProbe();
        var directory = Path.GetDirectoryName(home.Paths.DaemonConfigPath)!;
        Directory.CreateDirectory(Path.Combine(directory, ".install.lock"));
        File.WriteAllText(home.Paths.DaemonConfigPath, "{\"pinnedOrigin\":\"chrome-extension://stale\"}");

        var facts = MessageFactsTable.For(
            new SessionClosed("s-1", CloseReason.Canvas),
            TestStates.Epoch,
            logs.Logger,
            new FactSources(home.Paths)
        );

        Assert.Null(facts.PinnedOrigin);
    }

    [Fact]
    public void SessionClosed_WithAnAbsentPin_DeletesTheCapabilityOfEveryCapableSocket()
    {
        using var rig = new SocketRig(pinned: null);
        var session = rig.Rig.StartSession();
        var extension = rig.OpenExtension(session);
        var page = rig.OpenPage(session);

        rig.Rig.Send(new SessionClosed(session.SessionId, CloseReason.Canvas));

        Assert.False(rig.State.Sockets.Get(extension)!.HasCapability(session.SessionId));
        Assert.False(rig.State.Sockets.Get(page)!.HasCapability(session.SessionId));
        Assert.Contains("session-closed", rig.SentTypes(extension));
    }

    [Fact]
    public void Frame_WhenTheTouchSaveFails_Closes1011AndRunsNoOtherEffectOfThatFrame()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.OpenPage(session);
        rig.Rig.Fail = effect => effect is SaveSession;

        rig.Frame(id, SocketRig.Chat("user-message", session, new JsonObject { ["body"] = "hello", ["messageId"] = "m-1" }));

        var close = Assert.Single(rig.Closes(id));
        Assert.Equal((1011, "internal error"), (close.Code, close.Reason));
        Assert.Empty(rig.Rig.EffectsOf<InsertMessage>());
        Assert.Null(rig.State.Sockets.Touch);
    }

    [Fact]
    public void Frame_WhenTheTouchSaveSucceeds_RunsTheRestOfTheFrame()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.OpenPage(session);

        rig.Frame(id, SocketRig.Chat("user-message", session, new JsonObject { ["body"] = "hello", ["messageId"] = "m-1" }));

        Assert.Empty(rig.Closes(id));
        Assert.Single(rig.Rig.EffectsOf<InsertMessage>());
    }
}
