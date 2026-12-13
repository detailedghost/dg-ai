using Dg.Daemon.Store;
using Dg.Daemon.Wire;
using Dg.Daemon.Sessions;
using System.Text;
using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Sockets;

public sealed class FrameBudgetTests
{
    private const string BudgetReason = "invalid frame budget exceeded";

    private static JsonObject UnknownType(SessionRecord session) => SocketRig.Chat("not-a-frame", session);

    [Fact]
    public void InvalidFrames_TenAreTolerated_AndTheEleventhClosesWith1008()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        for (var i = 0; i < SocketLimits.InvalidFrameBudget; i++)
            rig.Frame(page, UnknownType(session));

        Assert.Empty(rig.Closes(page));
        Assert.Equal(SocketLimits.InvalidFrameBudget, rig.State.Sockets.Get(page)!.InvalidFrames);
        rig.Frame(page, UnknownType(session));
        var close = Assert.Single(rig.Closes(page));
        Assert.Equal(1008, close.Code);
        Assert.Equal(BudgetReason, close.Reason);
    }

    [Fact]
    public void InvalidFrames_MalformedJson_CountsOneEachSendsNoFrameAndClosesOnTheEleventh()
    {
        using var rig = new SocketRig();
        var id = rig.Open();

        for (var i = 0; i < 10; i++)
            rig.Raw(id, "{");

        Assert.Empty(rig.Sent(id));
        Assert.Empty(rig.Closes(id));
        Assert.Equal(10, rig.State.Sockets.Get(id)!.InvalidFrames);
        rig.Raw(id, "{");
        Assert.Empty(rig.Sent(id));
        var close = Assert.Single(rig.Closes(id));
        Assert.Equal((1008, BudgetReason), (close.Code, close.Reason));
    }

    [Fact]
    public void InvalidFrames_ErrorFramesAreStillSentBeforeTheClose()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var before = rig.Sent(page).Count;

        for (var i = 0; i < 11; i++)
            rig.Frame(page, UnknownType(session));

        Assert.Equal(11, rig.Sent(page).Count - before);
        Assert.Single(rig.Closes(page));
    }

    [Fact]
    public void InvalidFrames_AreCountedForEachSocketSeparately()
    {
        using var rig = new SocketRig();
        var first = rig.Open();
        var second = rig.Open();

        for (var i = 0; i < 11; i++)
            rig.Raw(first, "{");
        rig.Raw(second, "{");

        Assert.Single(rig.Closes(first));
        Assert.Empty(rig.Closes(second));
        Assert.Equal(1, rig.State.Sockets.Get(second)!.InvalidFrames);
    }

    [Fact]
    public void Payload_OneByteOverTheChatLimit_GetsTheByteCountErrorAndOneInvalidCount()
    {
        using var rig = new SocketRig();
        var id = rig.Open();
        var bytes = new byte[ChatFormat.MaxPayloadBytes + 1];
        Array.Fill(bytes, (byte)'a');

        rig.Raw(id, bytes);

        var error = Assert.Single(rig.Sent(id));
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal("transport-error", error.GetProperty("sessionId").GetString());
        Assert.Equal($"payload of {bytes.Length} bytes exceeds CHAT_MAX_PAYLOAD_BYTES ({ChatFormat.MaxPayloadBytes})", error.GetProperty("message").GetString());
        Assert.Equal(1, rig.State.Sockets.Get(id)!.InvalidFrames);
        Assert.Empty(rig.Closes(id));
    }

    [Fact]
    public void Payload_ExactlyAtTheChatLimit_IsParsedAndNotMeasuredAsOversized()
    {
        using var rig = new SocketRig();
        var id = rig.Open();
        var bytes = new byte[ChatFormat.MaxPayloadBytes];
        Array.Fill(bytes, (byte)'a');

        rig.Raw(id, bytes);

        Assert.Empty(rig.Sent(id));
        Assert.Equal(1, rig.State.Sockets.Get(id)!.InvalidFrames);
    }

    [Fact]
    public void Payload_CountsBytesAndNotCharacters()
    {
        using var rig = new SocketRig();
        var id = rig.Open();
        var text = new string('é', (ChatFormat.MaxPayloadBytes / 2) + 1);

        rig.Raw(id, text);

        var message = Assert.Single(rig.Sent(id)).GetProperty("message").GetString();
        Assert.Equal($"payload of {Encoding.UTF8.GetByteCount(text)} bytes exceeds CHAT_MAX_PAYLOAD_BYTES ({ChatFormat.MaxPayloadBytes})", message);
    }

    [Fact]
    public void Payload_OversizedFrame_StoresNothingEvenWhenItIsAValidMessage()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var frame = SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-1", ["body"] = new string('x', ChatFormat.MaxPayloadBytes) });

        rig.Frame(page, frame);

        Assert.Empty(rig.Store.PeekAll(session.SessionId));
        Assert.DoesNotContain("ack", rig.SentTypes(page));
    }

    [Fact]
    public void HandlerException_WhenTheStoreFails_ClosesWith1011InternalErrorAndSendsNoAck()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        rig.Rig.Fail = effect => effect is InsertMessage;

        rig.Frame(page, SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-1", ["body"] = "hi" }));

        var close = Assert.Single(rig.Closes(page));
        Assert.Equal((1011, "internal error"), (close.Code, close.Reason));
        Assert.DoesNotContain("ack", rig.SentTypes(page));
    }

    [Fact]
    public void HandlerException_WhenTheReducerThrows_ClosesThatSocketWith1011InternalError()
    {
        var harness = new ReducerHarness(
            TestStates.Start(),
            static (state, message, facts) => throw new InvalidOperationException("boom")
        );

        harness.Send(new SocketFrameReceived(7, "{}"u8.ToArray()));

        var close = Assert.Single(harness.Effects.OfType<CloseSocket>());
        Assert.Equal((7L, 1011, "internal error"), (close.SocketId, close.Code, close.Reason));
        Assert.Contains(harness.Log, line => line.Contains("SocketFrameReceived", StringComparison.Ordinal));
    }
}
