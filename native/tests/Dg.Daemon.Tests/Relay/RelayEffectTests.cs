using System.Text.Json.Nodes;
using Dg.Daemon.Relay;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayEffectTests
{
    private static JsonObject UploadRequest(string assetId) =>
        new()
        {
            ["verb"] = "upload",
            ["target"] = "#f",
            ["assetId"] = assetId,
            ["fileName"] = "upload.txt",
            ["fileSize"] = 5,
            ["fileType"] = "text/plain",
            ["filePath"] = "upload.txt",
        };

    private static IReadOnlyList<DeleteStagedAsset> Deletes(RelayRig rig) => [.. rig.Rig.Effects.OfType<DeleteStagedAsset>()];

    private static void AssertDeleted(RelayRig rig, string assetId)
    {
        var delete = Assert.Single(Deletes(rig));
        Assert.Equal(rig.SessionId, delete.SessionId);
        Assert.Equal(assetId, delete.AssetId);
        Assert.Contains(rig.Rig.Facts, facts => facts.Now == delete.At);
        Assert.Equal(rig.Rig.Now, delete.At);
        Assert.NotEqual(DateTimeOffset.UtcNow.Date, delete.At.Date);
    }

    public static TheoryData<string> Outcomes() => ["ok", "error", "timeout", "canceled", "closed", "disconnected-extension", "disconnected-requester", "refused-no-peer", "refused-version"];

    [Theory]
    [MemberData(nameof(Outcomes))]
    public void UploadRequest_OnEveryOutcome_EmitsOneDeleteStagedAssetForItsSessionAndAsset(string outcome)
    {
        using var rig = new RelayRig();
        var assetId = Guid.NewGuid().ToString();
        var cli = rig.OpenCli();
        var request = RelayRig.PwRequest("r-1", UploadRequest(assetId), timeoutMs: 20);
        long extension = 0;
        if (outcome != "refused-no-peer")
            extension = rig.OpenExtension(outcome == "refused-version" ? RelayRig.PwExtOlderVersion : RelayRig.PwExtMinVersion);

        rig.Post(cli, request);
        switch (outcome)
        {
            case "ok":
                rig.Post(extension, rig.PwResult("r-1"));
                break;
            case "error":
                rig.Post(extension, rig.PwResult("r-1", ok: false, error: "tab closed"));
                break;
            case "timeout":
                rig.Advance(TimeSpan.FromMilliseconds(20));
                break;
            case "canceled":
                rig.Post(cli, new JsonObject { ["type"] = PwExtFormat.CliCancelType, ["requestId"] = "r-1" });
                break;
            case "closed":
                rig.CloseSession();
                break;
            case "disconnected-extension":
                rig.Close(extension);
                break;
            case "disconnected-requester":
                rig.Close(cli);
                break;
        }

        AssertDeleted(rig, assetId);
    }

    [Fact]
    public void NonUploadRequest_EmitsNoDeleteStagedAsset()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));

        rig.Post(extension, rig.PwResult("r-1"));

        Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.Empty(Deletes(rig));
    }

    [Fact]
    public void UploadRequest_ThatFailsValidation_LeavesTheStagedAssetAlone()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        var request = UploadRequest(Guid.NewGuid().ToString());
        request["fileSize"] = "five";

        rig.Post(cli, RelayRig.PwRequest("r-1", request));

        Assert.Empty(Deletes(rig));
        Assert.Equal(1, rig.InvalidFrames(cli));
    }

    [Fact]
    public void DeleteStagedAsset_IsEmittedBeforeTheCliResultOfItsOutcome()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", UploadRequest(Guid.NewGuid().ToString())));

        rig.Post(extension, rig.PwResult("r-1"));

        var order = rig.Rig.Effects.Where(effect => effect is DeleteStagedAsset || (effect is SendFrame sent && sent.SocketId == cli)).Select(effect => effect.GetType().Name).ToList();
        Assert.Equal(["DeleteStagedAsset", "SendFrame"], order.TakeLast(2).ToList());
    }

    [Fact]
    public void BrowserRequestSend_ThatFails_SettlesTheRequestWithTheSendFailedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        var send = rig.Rig.Effects.OfType<SendFrame>().Single(frame => frame.SocketId == extension && frame.CompletionKey is not null);
        var key = Assert.NotNull(send.CompletionKey);

        rig.Rig.Send(new SendFailed(key));

        var answer = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(RelayTexts.PwExtSendFailed, answer.GetProperty("error").GetString());
        Assert.Null(rig.TimerKeyOf("pw-ext", "r-1"));
    }

    [Fact]
    public void CliResultSend_AndExtensionCancelSend_CarryNoCompletionKey()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: 20));

        rig.Advance(TimeSpan.FromMilliseconds(20));

        var sends = rig.Rig.Effects.OfType<SendFrame>().Where(frame => frame.SocketId == cli || frame.SocketId == extension).ToList();
        var types = sends.Select(frame => System.Text.Json.JsonDocument.Parse(frame.Payload).RootElement.GetProperty("type").GetString()).ToList();
        Assert.Contains("pw-ext-browser-cancel", types);
        Assert.Contains("cli-pw-ext-result", types);
        for (var i = 0; i < sends.Count; i++)
        {
            if (types[i] is "pw-ext-browser-cancel" or "cli-pw-ext-result")
                Assert.Null(sends[i].CompletionKey);
        }
    }

    [Fact]
    public void SendFailed_ForAKeyThatBelongsToNoPendingRequest_ChangesNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1"));
        rig.Post(extension, rig.PwResult("r-1"));
        var send = rig.Rig.Effects.OfType<SendFrame>().First(frame => frame.SocketId == extension && frame.CompletionKey is not null);
        var mark = rig.WireMark;

        rig.Rig.Send(new SendFailed(send.CompletionKey!.Value));

        Assert.Empty(rig.RelayWire(mark));
    }

    [Fact]
    public void ProtoRequest_WhoseBrowserSendFailed_IsRefusedAsUsedWhenResent()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        var send = rig.Rig.Effects.OfType<SendFrame>().Single(frame => frame.SocketId == extension && frame.CompletionKey is not null);
        rig.Rig.Send(new SendFailed(send.CompletionKey!.Value));

        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        var results = rig.Sent(cli, "cli-proto-result");
        Assert.Equal(RelayTexts.ProtoSendFailed, results[0].GetProperty("error").GetString());
        Assert.Equal(RelayTexts.ProtoUsed, results[1].GetProperty("error").GetString());
    }

    [Fact]
    public void InboxRequest_WhoseBrowserSendFailed_AnswersTheSendFailedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        var send = rig.Rig.Effects.OfType<SendFrame>().Single(frame => frame.SocketId == extension && frame.CompletionKey is not null);

        rig.Rig.Send(new SendFailed(send.CompletionKey!.Value));

        Assert.Equal(RelayTexts.InboxSendFailed, Assert.Single(rig.Sent(cli, "cli-inbox-result")).GetProperty("error").GetString());
    }

    [Fact]
    public void UploadRequest_ThatAStopRefused_EmitsOneDeleteStagedAsset()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var assetId = Guid.NewGuid().ToString();
        rig.Post(extension, new JsonObject { ["type"] = "pw-ext-stop", ["protocolVersion"] = ChatFormat.ProtocolVersion, ["sessionId"] = rig.SessionId, ["token"] = rig.Session.Token.Reveal() });

        rig.Post(cli, RelayRig.PwRequest("r-1", UploadRequest(assetId)));

        Assert.Equal(RelayTexts.PwExtStopped, Assert.Single(rig.Sent(cli, "cli-pw-ext-result")).GetProperty("error").GetString());
        AssertDeleted(rig, assetId);
    }
}
