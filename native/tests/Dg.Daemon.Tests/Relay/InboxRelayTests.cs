using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class InboxRelayTests
{
    private const string Result = "cli-inbox-result";
    private const string Forward = "inbox-browser-request";

    private static string Error(JsonElement frame) => frame.GetProperty("error").GetString()!;

    private static void AssertRefused(RelayRig rig, long cli, string text, int index = 0)
    {
        var results = rig.Sent(cli, Result);
        Assert.True(results.Count > index, $"no inbox result at {index}; got {results.Count}");
        Assert.False(results[index].GetProperty("ok").GetBoolean());
        Assert.Equal(text, Error(results[index]));
    }

    [Fact]
    public void CliRequest_SendsTheBrowserRequestWithNoDeadlineMemberAndTheResultComesBackAsValue()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);

        rig.Post(cli, RelayRig.InboxRequest("r-1", timeoutMs: null));
        rig.Post(extension, rig.InboxResult("r-1"));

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
                    ["request"] = new JsonObject { ["operation"] = "list-folders" },
                }
            ),
            sent.GetRawText()
        );
        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.True(
            RelayRig.JsonEqual(
                answer,
                new JsonObject
                {
                    ["type"] = Result,
                    ["sessionId"] = rig.SessionId,
                    ["requestId"] = "r-1",
                    ["ok"] = true,
                    ["value"] = new JsonObject { ["folders"] = new JsonArray(new JsonObject { ["id"] = "folder-a", ["name"] = "Reviewed" }) },
                }
            ),
            answer.GetRawText()
        );
    }

    [Fact]
    public void ExtensionResult_WithOkFalse_ReachesTheCliAsAnErrorResult()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-2"));

        rig.Post(extension, rig.InboxResult("r-2", ok: false, error: "expired"));

        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.True(RelayRig.JsonEqual(answer, new JsonObject { ["type"] = Result, ["sessionId"] = rig.SessionId, ["requestId"] = "r-2", ["ok"] = false, ["error"] = "expired" }), answer.GetRawText());
    }

    [Fact]
    public void CliRequest_WithNoExtension_AnswersThePairingHintAndKeepsNoPendingRequest()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        var text = Error(Assert.Single(rig.Sent(cli, Result)));
        Assert.StartsWith(RelayTexts.NoPeerStem(rig.SessionId), text, StringComparison.Ordinal);
        Assert.Contains("Start the session with dg agent start.", text, StringComparison.Ordinal);
        Assert.Contains("1.11.0", text, StringComparison.Ordinal);
        Assert.Contains("reload", text, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain("/start#_chat=", text, StringComparison.Ordinal);
    }

    [Fact]
    public void CliRequest_RefusedForNoPeer_BurnsTheIdEvenAfterAnExtensionConnects()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        var extension = rig.OpenExtension(RelayRig.InboxVersion);

        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.InboxUsed, 1);
        Assert.Empty(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_OnAnExtensionBelowTheInboxVersion_AnswersTheVersionRefusalAndBurnsTheId()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension("1.10.99");

        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.InboxOldVersion, 0);
        AssertRefused(rig, cli, RelayTexts.InboxUsed, 1);
    }

    [Fact]
    public void CliRequest_OnAnExtensionVersionWithBuildMetadata_IsForwarded()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension("1.11.0+build.1");

        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
        Assert.Empty(rig.Sent(cli, Result));
    }

    [Fact]
    public void CliRequest_WithTwoExtensionPeers_AnswersTheAmbiguityRefusal()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.OpenExtension(RelayRig.InboxVersion);

        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.InboxMultiple);
    }

    [Fact]
    public void CliRequest_PendingDuplicateFromTheSameRequester_IsDroppedBeforeTheRequesterCap()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        for (var i = 0; i < 8; i++)
            rig.Post(cli, RelayRig.InboxRequest($"id-{i}"));

        rig.Post(cli, RelayRig.InboxRequest("id-0"));

        Assert.Empty(rig.Sent(cli, Result));
        Assert.Equal(8, rig.Sent(extension, Forward).Count);
    }

    [Fact]
    public void CliRequest_PendingIdResentByAnotherCli_IsRefusedAsUsedAndTheFirstStaysPending()
    {
        using var rig = new RelayRig();
        var first = rig.OpenCli();
        var second = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(first, RelayRig.InboxRequest("a"));

        rig.Post(second, RelayRig.InboxRequest("a"));

        AssertRefused(rig, second, RelayTexts.InboxUsed);
        Assert.Empty(rig.Sent(first, Result));
    }

    [Fact]
    public void CliRequest_NinthPendingFromOneRequesterAcrossTwoSessions_IsRefusedAtTheRequesterCap()
    {
        using var rig = new RelayRig();
        var other = rig.Cli.Start("other", "/work/other");
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.OpenExtension(RelayRig.InboxVersion, session: other);
        for (var i = 0; i < 4; i++)
        {
            rig.Post(cli, RelayRig.InboxRequest($"a{i}"));
            rig.Post(cli, RelayRig.InboxRequest($"b{i}"));
        }

        rig.Post(cli, RelayRig.InboxRequest("ninth"));

        AssertRefused(rig, cli, RelayTexts.InboxTooMany);
    }

    [Fact]
    public void Timeout_AnswersTheTimeoutTextAndSendsTheExtensionNoCancelFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1", timeoutMs: 100));

        rig.Advance(TimeSpan.FromMilliseconds(100));

        AssertRefused(rig, cli, RelayTexts.InboxTimeout);
        Assert.Equal(["inbox-browser-request"], rig.Sockets.SentTypes(extension).Where(type => type.StartsWith("inbox-", StringComparison.Ordinal)).ToList());
    }

    [Fact]
    public void CliRequest_WithoutTimeoutMs_WaitsTheThirtySecondFeatureDefault()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1", timeoutMs: null));

        rig.Advance(TimeSpan.FromMilliseconds(InboxFormat.DefaultTimeoutMs - 1));
        Assert.Empty(rig.Sent(cli, Result));
        rig.Advance(TimeSpan.FromMilliseconds(1));

        AssertRefused(rig, cli, RelayTexts.InboxTimeout);
    }

    [Fact]
    public void RequesterClose_SendsNothingToAnyone()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        Assert.NotNull(rig.TimerKeyOf("inbox", "r-1"));
        var mark = rig.WireMark;

        rig.Close(cli);

        Assert.Empty(rig.RelayWire(mark));
        Assert.Null(rig.TimerKeyOf("inbox", "r-1"));
    }

    [Fact]
    public void ExtensionClose_AnswersTheDisconnectText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        rig.Close(extension);

        AssertRefused(rig, cli, RelayTexts.InboxExtensionGone);
    }

    [Fact]
    public void SessionClose_AnswersTheClosedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        rig.CloseSession();

        AssertRefused(rig, cli, RelayTexts.InboxClosed);
    }

    [Fact]
    public void ExtensionResult_FromASecondExtensionOrAPageOrForAnotherRequest_SettlesNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        var second = rig.OpenExtension(RelayRig.InboxVersion);
        var page = rig.OpenPage();

        Assert.NotNull(rig.TimerKeyOf("inbox", "r-1"));
        rig.Post(second, rig.InboxResult("r-1"));
        rig.Post(page, rig.InboxResult("r-1"));
        rig.Post(second, rig.InboxResult("other"));

        Assert.Empty(rig.Sent(cli, Result));
        Assert.NotNull(rig.TimerKeyOf("inbox", "r-1"));
    }

    [Fact]
    public void ExtensionResult_WithAWrongToken_SettlesNothingAndCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        var forged = rig.InboxResult("r-1");
        forged["token"] = "forged-token";

        rig.Post(extension, forged);

        Assert.Empty(rig.Sent(cli, Result));
        Assert.Equal(1, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ExtensionResult_ForADisconnectedRequester_IsNotRoutedToAnotherCli()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var other = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        Assert.Single(rig.Sent(extension, Forward));
        rig.Close(cli);

        rig.Post(extension, rig.InboxResult("r-1"));

        Assert.Empty(rig.Sent(other, Result));
        Assert.Null(rig.TimerKeyOf("inbox", "r-1"));
    }

    [Fact]
    public void ExtensionResult_ArrivingAfterTheTimeout_IsDroppedAndTheNextRequestIsAccepted()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("a", timeoutMs: 20));
        rig.Advance(TimeSpan.FromMilliseconds(20));

        rig.Post(extension, rig.InboxResult("a"));
        rig.Post(cli, RelayRig.InboxRequest("b"));
        rig.Post(extension, rig.InboxResult("b"));

        var results = rig.Sent(cli, Result);
        Assert.Equal(2, results.Count);
        Assert.Equal("b", results[1].GetProperty("requestId").GetString());
        Assert.True(results[1].GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void ExtensionResult_ThatFailsTheInboxValidator_StrikesTheExtensionAndKeepsTheRequestWaitingForTheTimeout()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1", timeoutMs: 100));

        rig.Post(extension, rig.InboxResult("r-1", new JsonObject { ["messages"] = new JsonArray(new JsonObject { ["id"] = "m", ["body"] = "raw" }) }));

        Assert.Empty(rig.Sent(cli, Result));
        Assert.Single(rig.Sent(extension, "error"));
        Assert.Equal(1, rig.InvalidFrames(extension));
        rig.Advance(TimeSpan.FromMilliseconds(100));
        AssertRefused(rig, cli, RelayTexts.InboxTimeout);
    }

    [Fact]
    public void ExtensionResult_OverTheFrameLimit_KeepsTheRequestWaitingAndStrikesTheExtension()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1", timeoutMs: 100));
        var raw = rig
            .InboxResult("r-1", new JsonObject { ["folders"] = new JsonArray(new JsonObject { ["id"] = "x", ["name"] = new string('x', ChatFormat.MaxPayloadBytes) }) })
            .ToJsonString();

        rig.PostText(extension, raw);

        Assert.Empty(rig.Sent(cli, Result));
        Assert.Equal(RelayTexts.Oversize(System.Text.Encoding.UTF8.GetByteCount(raw)), Assert.Single(rig.Sent(extension, "error")).GetProperty("message").GetString());
        Assert.Equal(1, rig.InvalidFrames(extension));
        rig.Advance(TimeSpan.FromMilliseconds(100));
        AssertRefused(rig, cli, RelayTexts.InboxTimeout);
    }

    [Fact]
    public void CliRequest_ThatFailsValidation_AnswersTheValidatorMessageAndCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var frame = RelayRig.InboxRequest("r-1");
        frame["operation"] = "nope";

        rig.Post(cli, frame);

        var answer = Assert.Single(rig.Sent(cli, Result));
        Assert.Equal("r-1", answer.GetProperty("requestId").GetString());
        Assert.Equal(
            "inbox CLI request.operation must be one of profile-get, profile-set, profile-list, cache-get, cache-set, browser",
            Error(answer)
        );
        Assert.Equal(1, rig.InvalidFrames(cli));
    }
}
