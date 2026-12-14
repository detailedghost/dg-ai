using System.Text;
using System.Text.Json.Nodes;
using Dg.Daemon.Relay;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayTouchFailureTests
{
    private sealed record FeatureCase(string Feature, string Version, string ResultType, string Gone, Func<string, JsonObject> Request, Func<RelayRig, string, bool, JsonObject> Result);

    private static FeatureCase Of(string feature) =>
        feature switch
        {
            "pw-ext" => new(feature, RelayRig.PwExtMinVersion, "cli-pw-ext-result", RelayTexts.PwExtExtensionGone, id => RelayRig.PwRequest(id), (rig, id, ok) => rig.PwResult(id, ok: ok, error: ok ? null : "boom")),
            "proto" => new(feature, "1.0.0", "cli-proto-result", RelayTexts.ProtoExtensionGone, id => RelayRig.ProtoRequest(id), (rig, id, ok) => rig.ProtoResult(id, ok: ok, error: ok ? null : "boom")),
            _ => new(feature, RelayRig.InboxVersion, "cli-inbox-result", RelayTexts.InboxExtensionGone, id => RelayRig.InboxRequest(id), (rig, id, ok) => rig.InboxResult(id, ok: ok, error: ok ? null : "boom")),
        };

    private static void AssertClosedWithInternalError(RelayRig rig, long socket)
    {
        var close = Assert.Single(rig.Sockets.Closes(socket));
        Assert.Equal((1011, "internal error"), (close.Code, close.Reason));
    }

    private static void AssertGoneOnce(RelayRig rig, FeatureCase feature, long cli)
    {
        var answer = Assert.Single(rig.Sent(cli, feature.ResultType));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(feature.Gone, answer.GetProperty("error").GetString());
    }

    [Theory]
    [InlineData("pw-ext", true)]
    [InlineData("pw-ext", false)]
    [InlineData("proto", true)]
    [InlineData("proto", false)]
    [InlineData("inbox", true)]
    [InlineData("inbox", false)]
    public void BrowserResult_WhenTheTouchSaveFails_KeepsTheRequestPendingSoTheCloseAnswersExtensionGone(string name, bool ok)
    {
        var feature = Of(name);
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(feature.Version);
        rig.Post(cli, feature.Request("r-1"));
        var before = rig.State.Relay;
        rig.Rig.Fail = effect => effect is SaveSession;

        rig.Post(extension, feature.Result(rig, "r-1", ok));
        rig.Rig.Fail = static _ => false;

        Assert.Empty(rig.Sent(cli, feature.ResultType));
        AssertClosedWithInternalError(rig, extension);
        Assert.Same(before, rig.State.Relay);
        Assert.NotNull(rig.TimerKeyOf(feature.Feature, "r-1"));

        rig.Close(extension);

        AssertGoneOnce(rig, feature, cli);
        Assert.Null(rig.TimerKeyOf(feature.Feature, "r-1"));
    }

    [Fact]
    public void ProtoProgress_WhenTheTouchSaveFails_KeepsTheRequestPendingWithNoStatusAndTheCloseAnswersExtensionGone()
    {
        var feature = Of("proto");
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(feature.Version);
        rig.Post(cli, feature.Request("r-1"));
        var before = rig.State.Relay;
        rig.Rig.Fail = effect => effect is SaveSession;

        rig.Post(extension, rig.Authed("proto-browser-progress", "r-1", new JsonObject { ["status"] = "loading" }));
        rig.Rig.Fail = static _ => false;

        Assert.Empty(rig.Sent(cli, feature.ResultType));
        AssertClosedWithInternalError(rig, extension);
        Assert.Same(before, rig.State.Relay);
        Assert.NotNull(rig.TimerKeyOf("proto", "r-1"));

        rig.Close(extension);

        AssertGoneOnce(rig, feature, cli);
        Assert.Null(rig.TimerKeyOf("proto", "r-1"));
    }

    [Theory]
    [InlineData("pw-ext")]
    [InlineData("proto")]
    [InlineData("inbox")]
    public void CliRequest_WhenTheTouchSaveFails_LeavesNoPendingEntryAndDoesNotBurnTheRequestId(string name)
    {
        var feature = Of(name);
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(feature.Version);
        var before = rig.State.Relay;
        rig.Rig.Fail = effect => effect is SaveSession;

        rig.Post(cli, feature.Request("r-1"));
        rig.Rig.Fail = static _ => false;

        Assert.Same(before, rig.State.Relay);
        Assert.Null(rig.TimerKeyOf(feature.Feature, "r-1"));
        Assert.Empty(rig.Sent(extension, $"{feature.Feature}-browser-request"));
        AssertClosedWithInternalError(rig, cli);

        var retry = rig.OpenCli();
        rig.Post(retry, feature.Request("r-1"));

        Assert.Single(rig.Sent(extension, $"{feature.Feature}-browser-request"));
        Assert.Empty(rig.Sent(retry, feature.ResultType));
        Assert.NotNull(rig.TimerKeyOf(feature.Feature, "r-1"));
    }

    [Fact]
    public void InboxRequest_ForwardsTheLastRequestMemberJsonEqualToTheCliFrame()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        const string frame = """
            {"type":"cli-inbox-request","requestId":"r-1","operation":"browser","request":{"operation":"nope"},"request":{ "operation" : "list-folders" ,
              "accountHint" : "h\u00e9llo \u2713 caf\u00e9 \ud83d\ude00 / ünï" },"timeoutMs":60000}
            """;

        rig.PostText(cli, frame);

        var forwarded = Assert.Single(rig.Sent(extension, InboxFormat.BrowserRequestType));
        var expected = new JsonObject { ["operation"] = "list-folders", ["accountHint"] = "h\u00e9llo \u2713 caf\u00e9 \ud83d\ude00 / ünï" };
        Assert.True(JsonNode.DeepEquals(expected, JsonNode.Parse(forwarded.GetProperty("request").GetRawText())), forwarded.GetRawText());
    }

    [Fact]
    public void RelayRaw_ScanAndOf_ToString_NeverPrintTheToken()
    {
        const string token = "live-session-token-value";
        var text = $$"""{"type":"pw-ext-browser-result","sessionId":"s","requestId":"r","token":"{{token}}"}""";

        var scanned = RelayRaw.Scan(Encoding.UTF8.GetBytes(text));
        var tree = RelayRaw.Of(Dg.Core.Json.JsJson.Parse(Encoding.UTF8.GetBytes(text)));

        Assert.Equal(token, scanned.Token!.Reveal());
        Assert.Equal(token, tree.Token!.Reveal());
        Assert.DoesNotContain(token, scanned.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(token, tree.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void RelayState_ToString_NeverPrintsTheSessionTokenWhileARequestIsPending()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(extension, rig.PwResult("r-1"));
        rig.Post(cli, RelayRig.PwRequest("r-2"));
        var token = rig.Session.Token.Reveal();

        Assert.DoesNotContain(token, rig.State.Relay.ToString(), StringComparison.Ordinal);
        Assert.All(rig.Rig.Effects.Where(effect => effect is not SendFrame), effect => Assert.DoesNotContain(token, effect.ToString(), StringComparison.Ordinal));
    }
}
