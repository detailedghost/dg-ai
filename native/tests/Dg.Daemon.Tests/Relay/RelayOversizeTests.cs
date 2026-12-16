using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayOversizeTests
{
    private const int PastTheCap = ChatFormat.MaxPayloadBytes + 1;
    private const int AtTheHeadroom = ChatFormat.MaxPayloadBytes + SocketLimits.PayloadHeadroomBytes;

    private static string PwOversized(RelayRig rig, string requestId, int bytes, string? token = null)
    {
        var frame = rig.PwResult(requestId, new JsonObject { ["text"] = "x", ["image"] = "" }, token: token);
        return RelayRig.FrameOfExactBytes(frame, "data.image", bytes);
    }

    [Theory]
    [InlineData(PastTheCap)]
    [InlineData(AtTheHeadroom)]
    public void PwExtResult_OverTheFrameLimit_SettlesTheCliThenSendsTheTransportErrorThenCountsOneInvalidFrame(int bytes)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var mark = rig.WireMark;

        rig.PostText(extension, PwOversized(rig, "r-1", bytes));

        var order = rig.RelayWire(mark).Select(frame => (frame.SocketId, frame.Type)).ToList();
        Assert.Equal([(cli, "cli-pw-ext-result"), (extension, "error")], order);
        var answer = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.PwExtOversized, answer.GetProperty("error").GetString());
        var transport = Assert.Single(rig.Sent(extension, "error"));
        Assert.Equal(RelayTexts.Oversize(bytes), transport.GetProperty("message").GetString());
        Assert.Equal("transport-error", transport.GetProperty("sessionId").GetString());
        Assert.Equal(1, rig.InvalidFrames(extension));
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void PwExtResult_OverTheFrameLimitWithAWrongToken_SettlesNothingAndStillCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.PostText(extension, PwOversized(rig, "r-1", PastTheCap, token: "forged-token"));

        Assert.Empty(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.Single(rig.Sent(extension, "error"));
        Assert.Equal(1, rig.InvalidFrames(extension));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void PwExtResult_OverTheFrameLimitFromASecondExtension_SettlesNothingAndStrikesIt()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var second = rig.OpenExtension();

        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
        rig.PostText(second, PwOversized(rig, "r-1", PastTheCap));

        Assert.Empty(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.Equal(1, rig.InvalidFrames(second));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void ExtensionPayload_OverTheLimitAndNotJson_LeavesPendingInboxAndPwExtRequestsAlone()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.PwExtStepVersion);
        rig.Post(cli, RelayRig.InboxRequest("i-1"));
        rig.Post(cli, RelayRig.PwRequest("p-1"));

        Assert.NotNull(rig.TimerKeyOf("inbox", "i-1"));
        rig.PostText(extension, new string('x', PastTheCap));

        Assert.Empty(rig.Sent(cli, "cli-inbox-result"));
        Assert.Empty(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.Equal(1, rig.InvalidFrames(extension));
        Assert.NotNull(rig.TimerKeyOf("inbox", "i-1"));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "p-1"));
    }

    [Fact]
    public void ExtensionPayload_OverTheLimitAndNotJson_FailsEveryProtoRequestOfThatExtension()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        rig.Post(cli, RelayRig.ProtoRequest("r-2"));
        var raw = new string('x', PastTheCap);

        rig.PostText(extension, raw);

        var results = rig.Sent(cli, "cli-proto-result");
        Assert.Equal(2, results.Count);
        Assert.All(results, frame => Assert.Equal(RelayTexts.ProtoUnreadable, frame.GetProperty("error").GetString()));
        Assert.Equal(RelayTexts.Oversize(PastTheCap), Assert.Single(rig.Sent(extension, "error")).GetProperty("message").GetString());
        Assert.Equal(1, rig.InvalidFrames(extension));
        Assert.Null(rig.TimerKeyOf("proto", "r-1"));
    }

    [Fact]
    public void ExtensionPayload_OverTheLimitAndNotJson_FromACliSocket_FailsNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        Assert.NotNull(rig.TimerKeyOf("proto", "r-1"));
        rig.PostText(cli, new string('x', PastTheCap));

        Assert.Empty(rig.Sent(cli, "cli-proto-result"));
        Assert.Equal(1, rig.InvalidFrames(cli));
        Assert.NotNull(rig.TimerKeyOf("proto", "r-1"));
    }

    [Fact]
    public void ProtoResult_OverTheLimitBecauseOfThePreview_DeliversTheVerdictWithoutItAndStrikesNobody()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var raw = rig.ProtoOversizedPreviewReply("r-1");
        var bytes = Encoding.UTF8.GetByteCount(raw);
        Assert.InRange(bytes, PastTheCap, AtTheHeadroom);

        rig.PostText(extension, raw);

        var answer = Assert.Single(rig.Sent(cli, "cli-proto-result"));
        Assert.True(answer.GetProperty("ok").GetBoolean());
        Assert.Equal("verdict", answer.GetProperty("data").GetProperty("kind").GetString());
        Assert.DoesNotContain("previewDataUrl", answer.GetRawText(), StringComparison.Ordinal);
        Assert.Empty(rig.Sent(extension, "error"));
        Assert.Equal(0, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ProtoResult_OverTheLimitAndStillInvalidAfterTheStrip_SettlesWithTheRejectedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        rig.PostText(extension, rig.ProtoOversizedPreviewReply("r-1", new JsonObject { ["extra"] = true }));

        var answer = Assert.Single(rig.Sent(cli, "cli-proto-result"));
        Assert.Equal(RelayTexts.ProtoRejected("unknown proto result field"), answer.GetProperty("error").GetString());
        Assert.Empty(rig.Sent(extension, "error"));
        Assert.Equal(0, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ProtoResult_OverTheLimitWithAnotherProtocolVersion_SettlesWithTheVersionMismatchText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        rig.PostText(extension, rig.ProtoOversizedPreviewReply("r-1", new JsonObject { ["protocolVersion"] = 2 }));

        var answer = Assert.Single(rig.Sent(cli, "cli-proto-result"));
        Assert.Equal(RelayTexts.ProtoRejected($"protocol version mismatch: daemon expects {ChatFormat.ProtocolVersion}"), answer.GetProperty("error").GetString());
    }

    [Fact]
    public void ProtoResult_OverTheLimitWithAForgedToken_SettlesWithTheAuthorizationText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        rig.PostText(extension, rig.ProtoOversizedPreviewReply("r-1", new JsonObject { ["token"] = "forged-token" }));

        var answer = Assert.Single(rig.Sent(cli, "cli-proto-result"));
        Assert.Equal(RelayTexts.ProtoRejected($"session {rig.SessionId} is not authorized for this frame"), answer.GetProperty("error").GetString());
    }

    [Fact]
    public void ProtoResult_OverTheLimitWithNoToken_SettlesWithTheTokenText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        rig.PostText(extension, rig.ProtoOversizedPreviewReply("r-1", new JsonObject { ["token"] = null }));

        var answer = Assert.Single(rig.Sent(cli, "cli-proto-result"));
        Assert.Equal(RelayTexts.ProtoRejected("chat frame.token must be a non-empty string"), answer.GetProperty("error").GetString());
    }

    [Fact]
    public void ProtoResult_OverTheLimitForNoPendingRequest_FailsTheOtherPendingRequestsAndStrikesTheExtension()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        rig.Post(cli, RelayRig.ProtoRequest("r-2"));
        var raw = rig.ProtoOversizedPreviewReply("unknown-id");

        rig.PostText(extension, raw);

        var results = rig.Sent(cli, "cli-proto-result");
        Assert.Equal(2, results.Count);
        Assert.All(results, frame => Assert.Equal(RelayTexts.ProtoUnreadable, frame.GetProperty("error").GetString()));
        Assert.Equal(RelayTexts.Oversize(Encoding.UTF8.GetByteCount(raw)), Assert.Single(rig.Sent(extension, "error")).GetProperty("message").GetString());
        Assert.Equal(1, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ProtoResult_OverTheLimitFromASecondExtension_SettlesNothingAndStrikesIt()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var second = rig.OpenExtension();
        var raw = rig.ProtoOversizedPreviewReply("r-1");

        Assert.NotNull(rig.TimerKeyOf("proto", "r-1"));
        rig.PostText(second, raw);

        Assert.Empty(rig.Sent(cli, "cli-proto-result"));
        Assert.NotNull(rig.TimerKeyOf("proto", "r-1"));
        Assert.Equal(RelayTexts.Oversize(Encoding.UTF8.GetByteCount(raw)), Assert.Single(rig.Sent(second, "error")).GetProperty("message").GetString());
        Assert.Equal(1, rig.InvalidFrames(second));
    }

    [Fact]
    public void ProtoResult_AtNormalSizeWithAWrongProtocolVersion_LeavesTheRequestPendingAndStrikesTheExtension()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var reply = rig.ProtoResult("r-1");
        reply["protocolVersion"] = 2;

        rig.Post(extension, reply);

        Assert.Empty(rig.Sent(cli, "cli-proto-result"));
        Assert.Single(rig.Sent(extension, "error"));
        Assert.Equal(1, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ExtensionPayload_OverTheLimitWithTheTypeAndIdsInAnyKeyOrder_StillSettlesThePendingRequest()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var raw = PwOversized(rig, "r-1", PastTheCap);
        var reordered = JsonNode.Parse(raw)!.AsObject();
        var reversed = new JsonObject();
        foreach (var key in reordered.Select(pair => pair.Key).Reverse().ToList())
            reversed[key] = reordered[key]!.DeepClone();
        var text = reversed.ToJsonString();

        rig.PostText(extension, text);

        Assert.Equal(RelayTexts.PwExtOversized, Assert.Single(rig.Sent(cli, "cli-pw-ext-result")).GetProperty("error").GetString());
    }
}
