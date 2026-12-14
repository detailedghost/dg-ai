using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayCheckOrderTests
{
    private static string Error(RelayRig rig, long cli, string type, int index = -1)
    {
        var results = rig.Sent(cli, type);
        return results[index < 0 ? results.Count + index : index].GetProperty("error").GetString()!;
    }

    [Fact]
    public void Features_ShareNoFrameTypeAcrossTheirRoles()
    {
        var all = new[] { RelayFeatures.PwExt, RelayFeatures.Proto, RelayFeatures.Inbox }.SelectMany(feature => feature.Frames.Values).ToList();

        Assert.Equal(all.Count, all.Distinct(StringComparer.Ordinal).Count());
    }

    [Fact]
    public void PwExtRequest_OnTwoOldExtensions_AnswersTheAmbiguityRefusalBeforeTheVersionRefusal()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.PwExtOlderVersion);
        rig.OpenExtension(RelayRig.PwExtOlderVersion);

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.Equal(RelayTexts.PwExtMultiple, Error(rig, cli, "cli-pw-ext-result"));
    }

    [Fact]
    public void InboxRequest_OnTwoOldExtensions_AnswersTheAmbiguityRefusalBeforeTheVersionRefusal()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension("1.0.0");
        rig.OpenExtension("1.0.0");

        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        Assert.Equal(RelayTexts.InboxMultiple, Error(rig, cli, "cli-inbox-result"));
    }

    [Fact]
    public void PwExtRequest_AfterTenThousandSettledIds_IsRefusedWithTheCapacityText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        for (var i = 0; i < 10_000; i++)
        {
            rig.Post(cli, RelayRig.PwRequest($"id-{i}"));
            rig.Post(extension, rig.PwResult($"id-{i}"));
        }
        Assert.Equal(10_000, rig.Sent(cli, "cli-pw-ext-result").Count);

        rig.Post(cli, RelayRig.PwRequest("one-too-many"));

        Assert.Equal("pw --ext request capacity reached; start a new session.", Error(rig, cli, "cli-pw-ext-result"));
        Assert.Equal(10_001, rig.Sent(cli, "cli-pw-ext-result").Count);
    }

    [Fact]
    public void InboxRequest_PastThePendingCapOfOneHundredTwentyEight_IsRefusedWithTheCapacityText()
    {
        using var rig = new RelayRig();
        rig.OpenExtension(RelayRig.InboxVersion);
        var requesters = Enumerable.Range(0, 17).Select(_ => rig.OpenCli()).ToList();
        for (var client = 0; client < 16; client++)
        {
            for (var i = 0; i < 8; i++)
                rig.Post(requesters[client], RelayRig.InboxRequest($"c{client}-{i}"));
        }

        rig.Post(requesters[16], RelayRig.InboxRequest("late"));

        Assert.Equal(RelayTexts.InboxCapacity, Error(rig, requesters[16], "cli-inbox-result"));
    }

    [Fact]
    public void InboxRequest_FromARequesterAtItsCapWithAUsedId_IsRefusedAtTheCapBeforeTheReplayCheck()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("settled"));
        rig.Post(extension, rig.InboxResult("settled"));
        for (var i = 0; i < 8; i++)
            rig.Post(cli, RelayRig.InboxRequest($"id-{i}"));

        rig.Post(cli, RelayRig.InboxRequest("settled"));

        Assert.Equal(RelayTexts.InboxTooMany, Error(rig, cli, "cli-inbox-result", -1));
    }

    [Fact]
    public void ProtoRequest_FromARequesterAtItsCapWithAUsedId_IsRefusedAsUsedBeforeTheRequesterCap()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("settled"));
        rig.Post(extension, rig.ProtoResult("settled"));
        for (var i = 0; i < 4; i++)
            rig.Post(cli, RelayRig.ProtoRequest($"id-{i}"));

        rig.Post(cli, RelayRig.ProtoRequest("settled"));

        Assert.Equal(RelayTexts.ProtoUsed, Error(rig, cli, "cli-proto-result"));
    }

    [Fact]
    public void ProtoRequest_ForAPendingIdOfAnotherRequesterWhoIsAtItsCap_IsRefusedAsDuplicate()
    {
        using var rig = new RelayRig();
        var first = rig.OpenCli();
        var second = rig.OpenCli();
        rig.OpenExtension();
        for (var i = 0; i < 4; i++)
            rig.Post(first, RelayRig.ProtoRequest($"id-{i}"));

        rig.Post(second, RelayRig.ProtoRequest("id-0"));

        Assert.Equal(RelayTexts.ProtoDuplicate, Error(rig, second, "cli-proto-result"));
    }

    [Fact]
    public void ProtoRequest_AtTheRequesterCapWhileThePendingCapIsAlsoFull_IsRefusedAtTheRequesterCap()
    {
        using var rig = new RelayRig();
        rig.OpenExtension();
        var requesters = Enumerable.Range(0, 8).Select(_ => rig.OpenCli()).ToList();
        for (var client = 0; client < 8; client++)
        {
            for (var i = 0; i < 4; i++)
                rig.Post(requesters[client], RelayRig.ProtoRequest($"c{client}-{i}"));
        }

        rig.Post(requesters[0], RelayRig.ProtoRequest("late"));

        Assert.Equal(RelayTexts.ProtoTooMany, Error(rig, requesters[0], "cli-proto-result"));
    }

    [Fact]
    public void ProtoRequest_ForAnIdOfAClosedSession_IsRefusedAsInactiveBeforeAnyOtherCheck()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1"));
        rig.Post(extension, rig.ProtoResult("r-1"));
        rig.MarkSessionClosed();

        rig.Post(cli, RelayRig.ProtoRequest("r-1"));

        Assert.Equal(RelayTexts.ProtoActive, Error(rig, cli, "cli-proto-result"));
    }

    [Fact]
    public void InboxRequest_ForAnIdOfAClosedSession_IsRefusedAsInactiveBeforeAnyOtherCheck()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1"));
        rig.Post(extension, rig.InboxResult("r-1"));
        rig.MarkSessionClosed();

        rig.Post(cli, RelayRig.InboxRequest("r-1"));

        Assert.Equal(RelayTexts.InboxActive, Error(rig, cli, "cli-inbox-result"));
    }

    [Fact]
    public void ProtoRequest_WithAnIdThatSettledOnAnotherSession_IsForwarded()
    {
        using var rig = new RelayRig();
        var other = rig.Cli.Start("other", "/work/other");
        var cliOther = rig.OpenCliFor(other);
        var extensionOther = rig.OpenExtension(session: other);
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("shared"));
        rig.Post(extension, rig.ProtoResult("shared"));

        rig.Post(cliOther, RelayRig.ProtoRequest("shared"));

        Assert.Single(rig.Sent(extensionOther, "proto-browser-request"));
        Assert.Empty(rig.Sent(cliOther, "cli-proto-result"));
    }

    [Fact]
    public void InboxRequest_AfterAnExtensionAnsweredWithAnErrorResult_StillAcceptsTheNextRequest()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("a"));
        rig.Post(extension, rig.InboxResult("a", ok: false, error: "provider failed"));

        rig.Post(cli, RelayRig.InboxRequest("b"));
        rig.Post(extension, rig.InboxResult("b"));

        var results = rig.Sent(cli, "cli-inbox-result");
        Assert.Equal([false, true], results.Select(frame => frame.GetProperty("ok").GetBoolean()).ToList());
    }

    [Theory]
    [InlineData("pw-ext")]
    [InlineData("inbox")]
    [InlineData("proto")]
    public void ExtensionResult_RefreshesTheSessionActivityBeforeItIsHandled(string feature)
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension("9.12.0");
        rig.Post(cli, feature switch { "pw-ext" => RelayRig.PwRequest("r-1"), "inbox" => RelayRig.InboxRequest("r-1"), _ => RelayRig.ProtoRequest("r-1") });
        var before = rig.State.Sessions.Get(rig.SessionId)!.LastActivityAt;
        rig.Rig.Now += TimeSpan.FromHours(1);

        rig.Post(extension, feature switch { "pw-ext" => rig.PwResult("r-1"), "inbox" => rig.InboxResult("r-1"), _ => rig.ProtoResult("r-1") });

        Assert.True(rig.State.Sessions.Get(rig.SessionId)!.LastActivityAt > before);
    }
}
