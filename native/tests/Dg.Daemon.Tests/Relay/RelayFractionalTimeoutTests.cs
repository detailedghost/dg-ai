using System.Text.Json.Nodes;
using Dg.Daemon.Runtime;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayFractionalTimeoutTests
{
    private const string Result = "cli-proto-result";
    private const string Forward = "proto-browser-request";

    private static TimeSpan TimerDue(RelayRig rig, string feature) =>
        rig.Rig.Effects.OfType<StartTimer>().Last(start => start.Key.Contains(feature, StringComparison.Ordinal)).Due;

    private static string Error(RelayRig rig, long cli, string type) => Assert.Single(rig.Sent(cli, type)).GetProperty("error").GetString()!;

    [Fact]
    public void ProtoRequest_WithAFractionalTimeout_SendsTheFractionToTheExtensionAndArmsTheTimerForIt()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.ProtoRequest("r-1", timeoutMs: 1.5));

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
                    ["timeoutMs"] = 1.5,
                }
            ),
            sent.GetRawText()
        );
        Assert.Equal(TimeSpan.FromMilliseconds(1.5), TimerDue(rig, "proto"));
    }

    [Fact]
    public void ProtoTimeout_WithAFractionalDeadlineAndALastStatus_PrintsTheFractionInTheText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1", timeoutMs: 1.5));
        rig.Post(extension, rig.Authed("proto-browser-progress", "r-1", new JsonObject { ["status"] = "loading" }));

        rig.Advance(TimeSpan.FromMilliseconds(1.5));

        Assert.Equal("Prototype scrape timed out after 1.5ms; last report from the extension: loading.", Error(rig, cli, Result));
    }

    [Fact]
    public void ProtoTimeout_WithAFractionalDeadlineAndNoReport_PrintsTheFractionInTheText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.ProtoRequest("r-1", timeoutMs: 1.5));

        rig.Advance(TimeSpan.FromMilliseconds(1.5));

        Assert.Equal(
            "Prototype scrape timed out after 1.5ms with no report from the extension. It may not have loaded https://example.test/account in a paired browser, or it predates this change; rebuild and reload the unpacked extension and retry.",
            Error(rig, cli, Result)
        );
    }

    [Fact]
    public void ProtoTimeout_WithAHalfMillisecondDeadline_SendsTheHalfClampsTheTimerToOneMillisecondAndFires()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.ProtoRequest("r-1", timeoutMs: 0.5));

        Assert.Equal(0.5, Assert.Single(rig.Sent(extension, Forward)).GetProperty("timeoutMs").GetDouble());
        Assert.Equal(TimeSpan.FromMilliseconds(1), TimerDue(rig, "proto"));
        Assert.Empty(rig.Sent(cli, Result));

        rig.Advance(TimeSpan.FromMilliseconds(1));

        Assert.StartsWith("Prototype scrape timed out after 0.5ms with no report", Error(rig, cli, Result), StringComparison.Ordinal);
        Assert.Null(rig.TimerKeyOf("proto", "r-1"));
    }

    [Fact]
    public void ProtoRequest_AtTheLargestAllowedTimeout_SendsItAndArmsTheTimerForIt()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.ProtoRequest("r-1", "plant", timeoutMs: ProtoFormat.MaxTimeoutMs));

        Assert.Equal(ProtoFormat.MaxTimeoutMs, Assert.Single(rig.Sent(extension, Forward)).GetProperty("timeoutMs").GetDouble());
        Assert.Equal(TimeSpan.FromMilliseconds(ProtoFormat.MaxTimeoutMs), TimerDue(rig, "proto"));

        rig.Advance(TimeSpan.FromMilliseconds(ProtoFormat.MaxTimeoutMs));

        Assert.Contains($"timed out after {ProtoFormat.MaxTimeoutMs}ms", Error(rig, cli, Result), StringComparison.Ordinal);
    }

    [Fact]
    public void PwExtTimeout_WithAnIntegerDeadline_StillPrintsTheWholeNumber()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", timeoutMs: 2500));

        rig.Advance(TimeSpan.FromMilliseconds(2500));

        Assert.Equal(RelayTexts.PwExtTimeout(2500), Error(rig, cli, "cli-pw-ext-result"));
    }

    [Fact]
    public void InboxTimeout_WithAnIntegerDeadline_StillGivesTheFixedText()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        rig.OpenExtension(RelayRig.InboxVersion);
        rig.Post(cli, RelayRig.InboxRequest("r-1", timeoutMs: 100));

        rig.Advance(TimeSpan.FromMilliseconds(100));

        Assert.Equal(RelayTexts.InboxTimeout, Error(rig, cli, "cli-inbox-result"));
    }
}
