using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Relay;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class PwExtRelayTests
{
    private const string Request = "cli-pw-ext-result";
    private const string Forward = "pw-ext-browser-request";
    private const string Cancel = "pw-ext-browser-cancel";

    private static string Error(JsonElement frame) => frame.GetProperty("error").GetString()!;

    private static void AssertRefused(RelayRig rig, long cli, string text, int index = 0)
    {
        var results = rig.Sent(cli, Request);
        Assert.True(results.Count > index, $"no pw-ext result at {index}; got {results.Count}");
        Assert.False(results[index].GetProperty("ok").GetBoolean());
        Assert.Equal(text, Error(results[index]));
    }

    [Fact]
    public void CliRequest_OnTheMinimumExtension_SendsTheBrowserRequestWithTheFeatureDefaultTimeoutAndNoStep()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: null));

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
                    ["request"] = new JsonObject { ["verb"] = "current" },
                    ["timeoutMs"] = PwExtFormat.DefaultTimeoutMs,
                }
            ),
            sent.GetRawText()
        );
    }

    [Fact]
    public void ExtensionResult_ReachesTheRequestingCliAsTheResultFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(extension, rig.PwResult("r-1"));

        var result = Assert.Single(rig.Sent(cli, Request));
        Assert.True(
            RelayRig.JsonEqual(
                result,
                new JsonObject
                {
                    ["type"] = Request,
                    ["sessionId"] = rig.SessionId,
                    ["requestId"] = "r-1",
                    ["ok"] = true,
                    ["data"] = new JsonObject { ["text"] = "x" },
                }
            ),
            result.GetRawText()
        );
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void ExtensionResult_WithOkFalse_ReachesTheCliAsAnErrorResult()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-2"));

        rig.Post(extension, rig.PwResult("r-2", ok: false, error: "tab closed"));

        var result = Assert.Single(rig.Sent(cli, Request));
        Assert.True(RelayRig.JsonEqual(result, new JsonObject { ["type"] = Request, ["sessionId"] = rig.SessionId, ["requestId"] = "r-2", ["ok"] = false, ["error"] = "tab closed" }), result.GetRawText());
    }

    [Theory]
    [InlineData(RelayRig.PwExtStepVersion, true)]
    [InlineData(RelayRig.PwExtMinVersion, false)]
    public void BrowserRequest_CarriesTheStepOnlyForAnExtensionFromTheStepVersion(string version, bool carriesStep)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(version);

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "current", ["step"] = "Reading the page address" }));

        var sent = Assert.Single(rig.Sent(extension, Forward));
        var request = sent.GetProperty("request");
        Assert.Equal(carriesStep, request.TryGetProperty("step", out var step));
        if (carriesStep)
            Assert.Equal("Reading the page address", step.GetString());
    }

    [Fact]
    public void Prepare_FillsAMissingStepFromTheVerbForAnExtensionThatUnderstandsIt()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.PwExtStepVersion);

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));
        rig.Post(cli, RelayRig.PwRequest("r-2", new JsonObject { ["verb"] = "click", ["target"] = "getByText(\"Sign in\")" }));

        var steps = rig.Sent(extension, Forward).Select(frame => frame.GetProperty("request").GetProperty("step").GetString()).ToList();
        Assert.Equal(["Listing tabs", "Clicking Sign in"], steps);
    }

    [Theory]
    [InlineData("tabs")]
    [InlineData("snapshot")]
    public void BrowserRequest_ForReadVerbs_ForwardsTheRequestMembersUnchanged(string verb)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var request = new JsonObject { ["verb"] = verb };
        if (verb == "snapshot")
            request["tabId"] = 5;

        rig.Post(cli, RelayRig.PwRequest("r-1", request));

        var sent = Assert.Single(rig.Sent(extension, Forward));
        Assert.True(RelayRig.JsonEqual(sent.GetProperty("request"), request));
    }

    [Fact]
    public void CliRequest_WithNoExtension_AnswersTheNoPeerRefusalAndKeepsTheIdUsable()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        rig.Post(cli, RelayRig.PwRequest("r-1"));
        AssertRefused(rig, cli, RelayTexts.PwExtNoPeer(rig.SessionId));
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_WithTwoExtensionPeers_AnswersTheAmbiguityRefusalAndSendsNoBrowserRequest()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var first = rig.OpenExtension();
        var second = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.PwExtMultiple);
        Assert.Empty(rig.Sent(first, Forward));
        Assert.Empty(rig.Sent(second, Forward));
    }

    [Fact]
    public void CliRequest_OnAnExtensionBelowTheMinimumVersion_AnswersTheVersionRefusalAndSendsNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.PwExtOlderVersion);

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.PwExtOldVersion);
        Assert.Empty(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_RefusedForVersion_BurnsTheRequestId()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.PwExtOlderVersion);

        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.PwExtOldVersion, 0);
        AssertRefused(rig, cli, RelayTexts.PwExtUsed, 1);
    }

    [Fact]
    public void CliRequest_OnAnExtensionWithAnUnparseableVersion_FailsTheVersionCheckWithTheBunText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(version: null);

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.PwExtOldVersion);
    }

    [Fact]
    public void CliRequest_OnTheExactMinimumVersion_IsForwarded()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.PwExtMinVersion);

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
    }

    [Theory]
    [InlineData("count", null)]
    [InlineData("unmask", "without")]
    [InlineData("dialog", "without")]
    [InlineData("network", "without")]
    [InlineData("webmcp-tools", "core-only")]
    [InlineData("dg-site", null)]
    [InlineData("dg-site", "core-only")]
    public void CliRequest_ForAVerbTheExtensionDoesNotList_AnswersTheSupportRefusalWithoutSending(string verb, string? listing)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(verbs: Listing(listing, verb));

        rig.Post(cli, RelayRig.PwRequest("r-1", VerbRequest(verb)));

        AssertRefused(rig, cli, RelayTexts.PwExtVerbRefused(verb));
        Assert.Empty(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_ForAVerbTheExtensionLists_IsForwardedAndAnsweredByTheExtensionResult()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(verbs: Listing("includes", "count"));

        rig.Post(cli, RelayRig.PwRequest("r-1", VerbRequest("count")));
        rig.Post(extension, rig.PwResult("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
        Assert.True(Assert.Single(rig.Sent(cli, Request)).GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void CliRequest_ForDgSiteOnAnExtensionThatListsIt_IsForwardedAndAnsweredByTheExtensionResult()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(verbs: Listing("includes", "dg-site"));

        rig.Post(cli, RelayRig.PwRequest("r-1", VerbRequest("dg-site")));
        rig.Post(extension, rig.PwResult("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
        Assert.True(Assert.Single(rig.Sent(cli, Request)).GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void CliRequest_ForAnOlderVerbOnAnExtensionThatListsNoVerbs_IsStillForwarded()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.Single(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_OnAClosedSession_AnswersTheActiveRefusalBeforeTheReplayRefusal()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(extension, rig.PwResult("r-1"));
        rig.MarkSessionClosed();

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        var last = rig.Sent(cli, Request).Last();
        Assert.Equal(RelayTexts.PwExtActive, Error(last));
    }

    [Fact]
    public void CliRequest_ThatReusesAnId_AfterItsRequestSettledOrTimedOut_IsRefusedAsUsed()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: 20));
        rig.Advance(TimeSpan.FromMilliseconds(20));
        Assert.Single(rig.Sent(cli, Request));
        var other = rig.OpenCli();

        rig.Post(other, RelayRig.PwRequest("r-1"));

        AssertRefused(rig, other, RelayTexts.PwExtUsed);
    }

    [Fact]
    public void CliRequest_AtTheRequesterCap_IsRefusedBeforeThePeersCheck()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("a"));
        rig.Post(cli, RelayRig.PwRequest("b"));
        rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("c"));

        var results = rig.Sent(cli, Request);
        Assert.Single(results);
        Assert.Equal(RelayTexts.PwExtTooMany, Error(results[0]));
    }

    [Fact]
    public void CliRequest_PastThePendingCapOfSixteen_IsRefusedForTheNinthRequester()
    {
        using var rig = new RelayRig();
        rig.OpenExtension();
        var requesters = Enumerable.Range(0, 9).Select(_ => rig.OpenCli()).ToList();
        foreach (var requester in requesters.Take(8))
        {
            rig.Post(requester, RelayRig.PwRequest(Guid.NewGuid().ToString()));
            rig.Post(requester, RelayRig.PwRequest(Guid.NewGuid().ToString()));
        }

        rig.Post(requesters[8], RelayRig.PwRequest("ninth"));

        AssertRefused(rig, requesters[8], RelayTexts.PwExtTooMany);
    }

    [Fact]
    public void CliRequest_ThatIsAPendingDuplicateFromTheSameRequester_IsRefusedAsUsedWithNoSecondSend()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        AssertRefused(rig, cli, RelayTexts.PwExtUsed);
        Assert.Single(rig.Sent(extension, Forward));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void RejectedText_IsCutToTwoThousandFortyEightCharacters()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(extension, rig.PwResult("r-1", new JsonObject { ["text"] = "x", [new string('k', 5000)] = true }));

        var text = Error(Assert.Single(rig.Sent(cli, Request)));
        Assert.Equal(2048, text.Length);
        Assert.StartsWith("pw --ext result could not be delivered: pw-ext response has unknown field \"kkk", text, StringComparison.Ordinal);
    }

    [Fact]
    public void Timeout_SendsTheExtensionCancelBeforeTheCliResultAndNamesTheWait()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: 20));
        var mark = rig.WireMark;
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));

        rig.Advance(TimeSpan.FromMilliseconds(20));

        var order = rig.RelayWire(mark).Select(frame => (frame.SocketId, frame.Type)).ToList();
        Assert.Equal([(extension, Cancel), (cli, Request)], order);
        var cancel = Assert.Single(rig.Sent(extension, Cancel));
        Assert.True(
            RelayRig.JsonEqual(cancel, new JsonObject { ["type"] = Cancel, ["sessionId"] = rig.SessionId, ["protocolVersion"] = ChatFormat.ProtocolVersion, ["requestId"] = "r-1" }),
            cancel.GetRawText()
        );
        AssertRefused(rig, cli, RelayTexts.PwExtTimeout(20));
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void ExtensionResult_ArrivingAfterTheTimeout_IsDropped()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: 20));
        rig.Advance(TimeSpan.FromMilliseconds(20));
        var results = rig.Sent(cli, Request).Count;
        Assert.Equal(1, results);

        rig.Post(extension, rig.PwResult("r-1"));

        Assert.Equal(results, rig.Sent(cli, Request).Count);
    }

    [Fact]
    public void TimerFired_ForAKeyWithNoPendingRequest_IsDropped()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var key = Assert.IsType<string>(rig.TimerKeyOf("pw-ext", "r-1"));
        rig.Post(extension, rig.PwResult("r-1"));
        Assert.Single(rig.Sent(cli, Request));
        var mark = rig.WireMark;

        rig.Rig.Send(new TimerFired(key));

        Assert.Empty(rig.RelayWire(mark));
    }

    [Fact]
    public void RequesterClose_SendsTheExtensionACancelAndWritesNothingToTheClosedSocket()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var mark = rig.WireMark;

        rig.Close(cli);

        var after = rig.RelayWire(mark);
        Assert.Equal([(extension, Cancel)], after.Select(frame => (frame.SocketId, frame.Type)).ToList());
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void ExtensionClose_AnswersTheRequesterTheDisconnectText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Close(extension);

        AssertRefused(rig, cli, RelayTexts.PwExtExtensionGone);
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void BothSocketsClosingInOneTurn_SendsNothingMoreAndLeavesNoPendingRequest()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
        var mark = rig.WireMark;

        rig.Close(cli);
        rig.Close(extension);

        Assert.DoesNotContain(rig.RelayWire(mark), frame => frame.SocketId == cli);
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void BrowserRequestSendFailure_FollowedByTheExtensionClose_GivesOneSendFailedResultAndTheCloseFindsNothing()
    {
        using var rig = new RelayRig();
        var assetId = Guid.NewGuid().ToString();
        var upload = new JsonObject
        {
            ["verb"] = "upload",
            ["target"] = "#f",
            ["assetId"] = assetId,
            ["fileName"] = "upload.txt",
            ["fileSize"] = 5,
            ["fileType"] = "text/plain",
            ["filePath"] = "upload.txt",
        };
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", upload));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
        var key = Assert.NotNull(rig.Rig.Effects.OfType<SendFrame>().Single(send => send.SocketId == extension && send.CompletionKey is not null).CompletionKey);

        rig.Rig.Send(new SendFailed(key));
        rig.Rig.Send(new SendCompleted(key));
        rig.Close(extension);
        rig.Close(extension);

        var answer = Assert.Single(rig.Sent(cli, Request));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.PwExtSendFailed, answer.GetProperty("error").GetString());
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
        Assert.Empty(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
        Assert.Empty(rig.Sent(extension, Cancel));
        var delete = Assert.Single(rig.Rig.Effects.OfType<DeleteStagedAsset>());
        Assert.Equal((rig.SessionId, assetId), (delete.SessionId, delete.AssetId));
    }

    [Fact]
    public void CliCancel_FromTheRequester_SendsTheExtensionACancelAndAnswersNoResult()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(cli, new JsonObject { ["type"] = PwExtFormat.CliCancelType, ["requestId"] = "r-1" });

        Assert.Single(rig.Sent(extension, Cancel));
        Assert.Empty(rig.Sent(cli, Request));
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void CliCancel_FromAnotherCliSocket_IsIgnoredAndTheRequestStillAnswers()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var other = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(other, new JsonObject { ["type"] = PwExtFormat.CliCancelType, ["requestId"] = "r-1" });
        rig.Post(extension, rig.PwResult("r-1"));

        Assert.Empty(rig.Sent(extension, Cancel));
        Assert.True(Assert.Single(rig.Sent(cli, Request)).GetProperty("ok").GetBoolean());
    }

    [Fact]
    public void SessionClose_AnswersEachPendingRequestTheClosedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        var page = rig.OpenPage();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.CloseSession();

        AssertRefused(rig, cli, RelayTexts.PwExtClosed);
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void ExtensionResult_FromASecondExtensionSocketOrAPage_IsIgnored()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var second = rig.OpenExtension();
        var page = rig.OpenPage();

        rig.Post(second, rig.PwResult("r-1", new JsonObject { ["text"] = "forged" }));
        rig.Post(page, rig.PwResult("r-1", new JsonObject { ["text"] = "forged" }));

        Assert.Empty(rig.Sent(cli, Request));
        Assert.NotNull(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void ExtensionResult_WithAWrongToken_IsIgnoredAndCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(extension, rig.PwResult("r-1", token: "forged-token"));

        Assert.Empty(rig.Sent(cli, Request));
        Assert.Equal(1, rig.InvalidFrames(extension));
    }

    [Fact]
    public void ExtensionResult_ForASettledRequest_IsIgnored()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(extension, rig.PwResult("r-1"));

        rig.Post(extension, rig.PwResult("r-1", new JsonObject { ["text"] = "late" }));

        var result = Assert.Single(rig.Sent(cli, Request));
        Assert.Equal("x", result.GetProperty("data").GetProperty("text").GetString());
    }

    [Fact]
    public void ExtensionResult_ThatFailsTheResultValidator_SettlesTheCliWithTheRejectedTextAndSendsNoError()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(extension, rig.PwResult("r-1", new JsonObject { ["text"] = "x", ["cookies"] = "a=b" }));

        AssertRefused(rig, cli, "pw --ext result could not be delivered: pw-ext response has unknown field \"cookies\"");
        Assert.Empty(rig.Sent(extension, "error"));
        Assert.Equal(0, rig.InvalidFrames(extension));
    }

    private static byte[] AnswerWithData(RelayRig rig, string requestId, string data) =>
        System.Text.Encoding.UTF8.GetBytes(
            $"{{\"type\":\"{PwExtFormat.BrowserResultType}\",\"protocolVersion\":{ChatFormat.ProtocolVersion},\"sessionId\":\"{rig.SessionId}\",\"token\":\"{rig.Session.Token.Reveal()}\",\"requestId\":\"{requestId}\",\"ok\":true,\"data\":{data}}}"
        );

    [Theory]
    [InlineData("{\"text\":\"x\",\"tools\":[]}", "[]")]
    [InlineData("{\"text\":\"x\",\"tools\":[{\"name\":\"dg_a\",\"title\":\"A\",\"description\":\"line\\none\",\"inputSchema\":\"{}\",\"annotations\":\"{}\"},{\"name\":\"dg_b\",\"description\":\"\"}]}", null)]
    public void ExtensionResult_WithAValidToolsMember_ReachesTheCliAsOkWithTheToolsBytesUnchanged(string data, string? expectedTools)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.PostBytes(extension, AnswerWithData(rig, "r-1", data));

        var result = Assert.Single(rig.Sent(cli, Request));
        Assert.True(result.GetProperty("ok").GetBoolean());
        var tools = result.GetProperty("data").GetProperty("tools").GetRawText();
        var marker = "\"tools\":";
        var sent = data[(data.IndexOf(marker, StringComparison.Ordinal) + marker.Length)..^1];
        Assert.Equal(sent, tools);
        if (expectedTools is not null)
            Assert.Equal(expectedTools, tools);
        Assert.Empty(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
    }

    [Fact]
    public void ExtensionResult_WithOneHundredAndOneTools_GivesTheCliTheRejectedTextAndSendsTheExtensionNoError()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var tools = $"[{string.Join(',', Enumerable.Range(0, 101).Select(index => $"{{\"name\":\"dg_{index}\",\"description\":\"d\"}}"))}]";

        rig.PostBytes(extension, AnswerWithData(rig, "r-1", $"{{\"text\":\"x\",\"tools\":{tools}}}"));

        AssertRefused(rig, cli, "pw --ext result could not be delivered: pw-ext response.tools exceeds 100 entries");
        Assert.Empty(rig.Sent(extension, "error"));
        Assert.Single(rig.Sent(cli, Request));
        Assert.Empty(rig.State.Relay.Of(RelayFeatureId.PwExt).Pending);
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void CliRequest_ThatFailsValidation_AnswersTheValidatorMessageAndCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "not-a-verb" }));

        var result = Assert.Single(rig.Sent(cli, Request));
        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("r-1", result.GetProperty("requestId").GetString());
        Assert.Equal(1, rig.InvalidFrames(cli));
    }

    [Fact]
    public void CliCancel_ThatFailsValidation_AnswersOneErrorFrameAndCountsOneInvalidFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();

        rig.Post(cli, new JsonObject { ["type"] = PwExtFormat.CliCancelType });

        Assert.Single(rig.Sent(cli, "error"));
        Assert.Equal(1, rig.InvalidFrames(cli));
    }

    private static JsonObject VerbRequest(string verb) =>
        verb switch
        {
            "count" => new JsonObject { ["verb"] = "count", ["target"] = "#q" },
            "unmask" => new JsonObject { ["verb"] = "unmask", ["minutes"] = 15 },
            "dialog" => new JsonObject { ["verb"] = "dialog", ["answer"] = "dismiss" },
            "dg-site" => new JsonObject { ["verb"] = "dg-site", ["mode"] = "alive", ["session"] = "default" },
            _ => new JsonObject { ["verb"] = verb },
        };

    private static readonly string[] CoreVerbs = ["current", "tabs", "new", "select", "close", "snapshot", "click", "fill", "type", "upload"];

    private static readonly string[] ListedVerbs =
        ["count", "unmask", "trusted", "pick", "dialog", "network", "storage", "fetch", "credential", "press", "webmcp-tools", "webmcp-call", "dg-site"];

    private static JsonNode? Listing(string? kind, string verb)
    {
        string[]? names = kind switch
        {
            null => null,
            "core-only" => CoreVerbs,
            "includes" => [.. CoreVerbs, verb],
            _ => [.. CoreVerbs, .. ListedVerbs.Where(name => name != verb)],
        };
        return names is null ? null : new JsonArray([.. names.Select(name => (JsonNode)name)]);
    }
}
