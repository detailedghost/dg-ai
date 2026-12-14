using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayDispatchTests
{
    public static TheoryData<string, string> Features() =>
        new()
        {
            { PwExtFormat.CliRequestType, "cli-pw-ext-result" },
            { InboxFormat.CliRequestType, "cli-inbox-result" },
            { ProtoFormat.CliRequestType, "cli-proto-result" },
        };

    private static JsonObject Invalid(string type, string requestId) =>
        type switch
        {
            PwExtFormat.CliRequestType => RelayRig.PwRequest(requestId, new JsonObject { ["verb"] = "not-a-verb" }),
            InboxFormat.CliRequestType => new JsonObject { ["type"] = type, ["requestId"] = requestId, ["operation"] = "nope" },
            _ => RelayRig.ProtoRequest(requestId, "nope"),
        };

    [Theory]
    [MemberData(nameof(Features))]
    public void CliRequest_ThatFailsValidation_GetsOneRefuseResultForItsIdAndCountsOneInvalidFrame(string type, string resultType)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        rig.Post(cli, Invalid(type, "r-1"));

        var answer = Assert.Single(rig.Sent(cli, resultType));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal("r-1", answer.GetProperty("requestId").GetString());
        Assert.Equal(rig.SessionId, answer.GetProperty("sessionId").GetString());
        Assert.False(string.IsNullOrEmpty(answer.GetProperty("error").GetString()));
        Assert.Equal(1, rig.InvalidFrames(cli));
    }

    [Theory]
    [MemberData(nameof(Features))]
    public void CliRequest_WithAnIdOver128Characters_GetsTheInvalidRequestId(string type, string resultType)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        rig.Post(cli, Invalid(type, new string('x', 129)));

        var answer = Assert.Single(rig.Sent(cli, resultType));
        Assert.Equal("invalid-request", answer.GetProperty("requestId").GetString());
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(1, rig.InvalidFrames(cli));
    }

    [Theory]
    [MemberData(nameof(Features))]
    public void CliRequest_WithNoRequestId_GetsTheInvalidRequestId(string type, string resultType)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var frame = Invalid(type, "gone");
        frame.Remove("requestId");

        rig.Post(cli, frame);

        var answer = Assert.Single(rig.Sent(cli, resultType));
        Assert.Equal("invalid-request", answer.GetProperty("requestId").GetString());
        Assert.Equal(1, rig.InvalidFrames(cli));
    }

    [Theory]
    [MemberData(nameof(Features))]
    public void CliRequest_WithAnIdOfExactly128Characters_KeepsItInTheRefuseResult(string type, string resultType)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var id = new string('x', 128);

        rig.Post(cli, Invalid(type, id));

        Assert.Equal(id, Assert.Single(rig.Sent(cli, resultType)).GetProperty("requestId").GetString());
    }

    [Fact]
    public void CliRequest_WithAValidatorMessageOver2048Characters_IsCutToExactly2048()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var request = new JsonObject { ["verb"] = "current", [new string('k', 5000)] = 1 };

        rig.Post(cli, RelayRig.PwRequest("r-1", request));

        var text = Assert.Single(rig.Sent(cli, "cli-pw-ext-result")).GetProperty("error").GetString()!;
        Assert.Equal(2048, text.Length);
    }

    [Fact]
    public void CliRequestsThatFailValidation_EachCountOneInvalidFrame_AndTheEleventhClosesTheSocket()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        for (var i = 0; i < SocketLimits.InvalidFrameBudget; i++)
            rig.Post(cli, Invalid(PwExtFormat.CliRequestType, $"r-{i}"));
        Assert.Empty(rig.Sockets.Closes(cli));
        rig.Post(cli, Invalid(PwExtFormat.CliRequestType, "r-last"));

        var close = Assert.Single(rig.Sockets.Closes(cli));
        Assert.Equal(1008, close.Code);
    }

    [Fact]
    public void BrowserResult_SentOnACliSocket_IsNotRoutedToAPendingRequest()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
        rig.Post(cli, rig.PwResult("r-1"));

        Assert.Empty(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void SessionClose_WithTwoPendingRequestsOfTwoFeatures_SendsTheClosedFramesBeforeTheResultsInFeatureOrder()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.PwExtStepVersion);
        rig.Post(cli, RelayRig.PwRequest("p-1"));
        rig.Post(cli, RelayRig.InboxRequest("i-1"));
        var mark = rig.WireMark;

        rig.CloseSession();

        var onCli = rig.RelayWire(mark).Where(frame => frame.SocketId == cli).Select(frame => frame.Type).ToList();
        var closed = onCli.IndexOf("session-closed");
        Assert.True(closed >= 0, string.Join(",", onCli));
        var results = onCli.Where(type => type is "cli-inbox-result" or "cli-pw-ext-result").ToList();
        Assert.Equal(["cli-inbox-result", "cli-pw-ext-result"], results);
        Assert.True(onCli.IndexOf("cli-inbox-result") > closed && onCli.IndexOf("cli-pw-ext-result") > closed, string.Join(",", onCli));
        Assert.Null(rig.TimerKeyOf("pw-ext", "p-1"));
        Assert.Null(rig.TimerKeyOf("inbox", "i-1"));
    }

    [Fact]
    public void SessionClose_FailsEachPendingRequestOfTheSessionInInsertionOrder()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("p-1"));
        rig.Post(cli, RelayRig.PwRequest("p-2"));

        rig.CloseSession();

        var ids = rig.Sent(cli, "cli-pw-ext-result").Select(frame => frame.GetProperty("requestId").GetString()).ToList();
        Assert.Equal(["p-1", "p-2"], ids);
    }

    [Fact]
    public void SocketClosed_ForSeveralPendingRequests_EndsThemInPendingInsertionOrder()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("p-1"));
        rig.Post(cli, RelayRig.PwRequest("p-2"));

        rig.Close(extension);

        var ids = rig.Sent(cli, "cli-pw-ext-result").Select(frame => frame.GetProperty("requestId").GetString()).ToList();
        Assert.Equal(["p-1", "p-2"], ids);
    }

    [Fact]
    public void CliRequest_OnAnotherSessionOfTheSameSocketOwner_UsesThatSessionsExtensionOnly()
    {
        using var rig = new RelayRig();
        var other = rig.Cli.Start("other", "/work/other");
        var cliOther = rig.OpenCliFor(other);
        var own = rig.OpenExtension();
        var theirs = rig.OpenExtension(session: other);

        rig.Post(cliOther, RelayRig.PwRequest("r-1"));

        Assert.Single(rig.Sent(theirs, "pw-ext-browser-request"));
        Assert.Empty(rig.Sent(own, "pw-ext-browser-request"));
    }

    [Fact]
    public void DaemonShutdown_WithAPendingRequest_SendsTheClosedResultBeforeTheCliSocketCloses()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("p-1"));
        var from = rig.Rig.Effects.Count;

        rig.Rig.Send(new Dg.Daemon.Sessions.SessionClosed(rig.SessionId, Dg.Daemon.Sessions.CloseReason.DaemonShutdown));

        var onCli = rig.Rig.Effects.Skip(from)
            .Select(effect => effect switch
            {
                SendFrame send when send.SocketId == cli => System.Text.Json.JsonDocument.Parse(send.Payload).RootElement.GetProperty("type").GetString(),
                CloseSocket close when close.SocketId == cli => "close",
                _ => null,
            })
            .OfType<string>()
            .ToList();
        Assert.Equal(["session-closed", "cli-pw-ext-result", "close"], onCli);
    }
}
