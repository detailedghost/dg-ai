using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class ProtoRelayTests
{
    private const string Result = "cli-proto-result";
    private const string Forward = "proto-browser-request";
    private const string Cancel = "proto-browser-cancel";

    private static string Error(JsonElement frame) => frame.GetProperty("error").GetString()!;

    private static void AssertRefused(RelayRig rig, long cli, string text, int index = 0)
    {
        var results = rig.Sent(cli, Result);
        Assert.True(results.Count > index, $"no proto result at {index}; got {results.Count}");
        Assert.False(results[index].GetProperty("ok").GetBoolean());
        Assert.Equal(text, Error(results[index]));
    }

    private static JsonObject Progress(RelayRig rig, string requestId, string status) => rig.Authed("proto-browser-progress", requestId, new JsonObject { ["status"] = status });

    [Fact]
    public void CliRequest_SendsTheBrowserRequestWithTheNamedDeadlineAndTheResultComesBackWithData()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension("1.0.0");

        rig.Post(cli, RelayRig.ProtoRequest("r-1", timeoutMs: 1000));
        rig.Post(extension, rig.ProtoResult("r-1"));

        var sent = Assert.Single(rig.Sent(extension, Forward));
        Assert.True(
            RelayRig.JsonEqual(
                sent,
                new JsonObject
                {
                    ["type"] = Forward,
                    ["sessionId"] = rig.SessionId,
                    ["protocolVersion"] = ChatFormat.ProtocolVersion,
                    ["requestId"] = "r-1",
                    ["phase"] = "scrape",
                    ["slug"] = RelayRig.ProtoSlug,
                    ["markedUrl"] = RelayRig.ProtoUrl,
                    ["timeoutMs"] = 1000,
                }
            ),
            sent.GetRawText()
        );
        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.True(RelayRig.JsonEqual(answer, new JsonObject { ["type"] = Result, ["sessionId"] = rig.SessionId, ["requestId"] = "r-1", ["ok"] = true, ["data"] = RelayRig.ProtoData() }), answer.GetRawText());
    }

    [Theory]
    [InlineData("scrape", ProtoFormat.DefaultScrapeTimeoutMs)]
    [InlineData("plant", ProtoFormat.DefaultPlantTimeoutMs)]
    public void CliRequest_WithoutTimeoutMs_SendsThePhaseDefaultAsTheDeadline(string phase, int expected)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.ProtoRequest("r-1", phase, timeoutMs: null));

        Assert.Equal(expected, Assert.Single(rig.Sent(extension, Forward)).GetProperty("timeoutMs").GetInt32());
    }

    [Fact]
    public void ExtensionResult_NotReady_ReachesTheCliWithNotReadyAndNoErrorKey()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1", "plant"));
        var notReady = new JsonObject { ["code"] = "login-page", ["message"] = "the page requires sign-in", ["landedUrl"] = "https://example.test/login" };
        var reply = rig.ProtoResult("r-1", ok: false, error: null);
        reply.Remove("error");
        reply["notReady"] = notReady.DeepClone();

        rig.Post(extension, reply);

        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.True(RelayRig.JsonEqual(answer, new JsonObject { ["type"] = Result, ["sessionId"] = rig.SessionId, ["requestId"] = "r-1", ["ok"] = false, ["notReady"] = notReady }), answer.GetRawText());
    }

    [Fact]
    public void ExtensionResult_WithOkFalse_ReachesTheCliAsAnErrorResult()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        rig.Post(extension, rig.ProtoResult("r-1", ok: false, error: "expired"));

        AssertRefused(rig, cli, "expired");
    }

    [Fact]
    public void ExtensionResult_ReachesOnlyTheRequestingCli()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var other = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        rig.Post(extension, rig.ProtoResult("r-1"));

        Assert.Single(rig.Sent(cli, Result));
        Assert.Empty(rig.Sent(other, Result));
    }

    [Theory]
    [InlineData(null)]
    [InlineData("1.0.0")]
    [InlineData("0.0.1")]
    public void CliRequest_OnAnyExtensionVersion_IsForwarded(string? version)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(version);

        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_WithNoExtensionOrSeveral_AnswersTheMatchingRefusalAndKeepsTheIdUsable()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var first = rig.OpenExtension();
        var second = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        rig.Close(second);

        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        var results = rig.Sent(cli, Result);
        Assert.StartsWith(RelayTexts.NoPeerStem(rig.SessionId), Error(results[0]), StringComparison.Ordinal);
        Assert.Equal(RelayTexts.ProtoMultiple, Error(results[1]));
        Assert.Equal(2, results.Count);
        Assert.Single(rig.Sent(first, Forward));
    }

    [Fact]
    public void CliRequest_PendingDuplicateFromTheSameRequester_IsDroppedWithNoAnswer()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        Assert.Empty(rig.Sent(cli, Result));
        Assert.Single(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_PendingIdFromAnotherCli_IsRefusedAsDuplicateWithoutReplacingTheOriginal()
    {
        using var rig = new RelayRig();
        var first = rig.OpenCli();
        var second = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(first, RelayRig.ProtoRequest("r-1"));

        rig.Post(second, RelayRig.ProtoRequest("r-1"));
        rig.Post(extension, rig.ProtoResult("r-1"));

        AssertRefused(rig, second, RelayTexts.ProtoDuplicate);
        Assert.True(Assert.Single(rig.Sent(first, Result)).GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void CliRequest_ForAnIdThatAlreadySettled_IsRefusedAsUsed()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        rig.Post(extension, rig.ProtoResult("r-1"));

        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.ProtoUsed, 1);
    }

    [Fact]
    public void CliRequest_FifthPendingFromOneRequester_IsRefusedAtTheRequesterCap()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        for (var i = 0; i < 4; i++)
            rig.Post(cli, RelayRig.ProtoRequest($"id-{i}"));

        rig.Post(cli, RelayRig.ProtoRequest("fifth"));

        AssertRefused(rig, cli, RelayTexts.ProtoTooMany);
    }

    [Fact]
    public void CliRequest_PastThePendingCapOfThirtyTwo_IsRefusedWithTheCapacityText()
    {
        using var rig = new RelayRig();
        rig.OpenExtension();
        var requesters = Enumerable.Range(0, 9).Select(_ => rig.OpenCli()).ToList();
        for (var client = 0; client < 8; client++)
        {
            for (var i = 0; i < 4; i++)
                rig.Post(requesters[client], RelayRig.ProtoRequest($"c{client}-{i}"));
        }

        rig.Post(requesters[8], RelayRig.ProtoRequest("late"));

        AssertRefused(rig, requesters[8], RelayTexts.ProtoCapacity);
    }

    [Fact]
    public void Timeout_WithAProgressReport_NamesTheLastStatus()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a", timeoutMs: 250));
        rig.Post(extension, Progress(rig, "a", "loading"));

        rig.Advance(TimeSpan.FromMilliseconds(250));

        AssertRefused(rig, cli, RelayTexts.ProtoTimeoutReported("scrape", 250, "loading"));
    }

    [Fact]
    public void Timeout_WithNoReport_NamesThePageWithoutItsHashAndSendsNoCancelFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a", timeoutMs: 20));

        rig.Advance(TimeSpan.FromMilliseconds(20));

        AssertRefused(rig, cli, RelayTexts.ProtoTimeoutQuiet("scrape", 20, "https://example.test/account"));
        Assert.Empty(rig.Sent(extension, Cancel));
    }

    [Fact]
    public void Progress_FromAConnectedSocketThatDoesNotOwnTheRequest_IsIgnoredAndTheTimeoutIsQuiet()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var owner = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a", timeoutMs: 30));
        var other = rig.OpenExtension();
        Assert.Equal(owner, rig.State.Relay.Of(Dg.Daemon.Relay.RelayFeatureId.Proto).Find(rig.SessionId, "a")!.Extension);
        Assert.NotNull(rig.State.Sockets.Get(other));

        rig.Post(other, Progress(rig, "a", "forged"));
        rig.Advance(TimeSpan.FromMilliseconds(30));

        Assert.DoesNotContain("forged", Error(Assert.Single(rig.Sent(cli, Result))), StringComparison.Ordinal);
        AssertRefused(rig, cli, RelayTexts.ProtoTimeoutQuiet("scrape", 30, "https://example.test/account"));
    }

    [Fact]
    public void Progress_FromTheOwnerSocket_SetsTheLastStatusTheTimeoutNames()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var owner = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a", timeoutMs: 30));
        rig.OpenExtension();

        rig.Post(owner, Progress(rig, "a", "loading"));
        rig.Advance(TimeSpan.FromMilliseconds(30));

        AssertRefused(rig, cli, RelayTexts.ProtoTimeoutReported("scrape", 30, "loading"));
    }

    [Fact]
    public void ExtensionResult_ArrivingAfterTheTimeout_IsDroppedAndTheNextRequestIsAccepted()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a", timeoutMs: 20));
        rig.Advance(TimeSpan.FromMilliseconds(20));

        rig.Post(extension, rig.ProtoResult("a"));
        rig.Post(cli, RelayRig.ProtoRequest("b"));
        rig.Post(extension, rig.ProtoResult("b"));

        var results = rig.Sent(cli, Result);
        Assert.Equal(2, results.Count);
        Assert.Equal("b", results[1].GetProperty("requestId").GetString());
        Assert.True(results[1].GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void RequesterClose_SendsNothingToAnyoneAndTheExtensionGetsNoCancel()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a"));
        Assert.NotNull(rig.TimerKeyOf("proto", "a"));
        var mark = rig.WireMark;

        rig.Close(cli);

        Assert.Empty(rig.RelayWire(mark));
        Assert.Null(rig.TimerKeyOf("proto", "a"));
    }

    [Fact]
    public void ExtensionClose_AnswersTheDisconnectText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a"));

        rig.Close(extension);

        AssertRefused(rig, cli, RelayTexts.ProtoExtensionGone);
    }

    [Fact]
    public void SessionClose_AnswersTheClosedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("a"));

        rig.CloseSession();

        AssertRefused(rig, cli, RelayTexts.ProtoClosed);
    }

    [Fact]
    public void ExtensionResult_FromASecondExtensionAPageOrWithAWrongToken_SettlesNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var second = rig.OpenExtension();
        var page = rig.OpenPage();
        var forged = rig.ProtoResult("r-1");
        forged["token"] = "forged-token";

        rig.Post(second, rig.ProtoResult("r-1"));
        rig.Post(page, rig.ProtoResult("r-1"));
        rig.Post(extension, forged);

        Assert.Empty(rig.Sent(cli, Result));
        Assert.Equal(1, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ExtensionResult_ThatFailsTheResultValidator_SettlesTheCliWithTheRejectedTextAndSendsNoError()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var reply = rig.ProtoResult("r-1");
        reply["extra"] = true;

        rig.Post(extension, reply);

        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.ProtoRejected("unknown proto result field"), Error(answer));
        Assert.Empty(rig.Sent(extension, "error"));
        Assert.Equal(0, rig.InvalidFrames(extension));
    }

    [Fact]
    public void CliRequest_ThatFailsValidation_AnswersTheValidatorMessageAndCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        rig.Post(cli, RelayRig.ProtoRequest("r-1", "nope"));

        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.Equal("r-1", answer.GetProperty("requestId").GetString());
        Assert.Equal("proto cli request.phase must be \"scrape\" or \"plant\"", Error(answer));
        Assert.Equal(1, rig.InvalidFrames(cli));
    }
}
