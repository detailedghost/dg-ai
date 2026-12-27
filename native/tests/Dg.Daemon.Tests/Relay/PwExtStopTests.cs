using System.Text.Json.Nodes;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Relay;

public sealed class PwExtStopTests
{
    private const string Result = "cli-pw-ext-result";
    private const string Forward = "pw-ext-browser-request";

    private static JsonObject Stop(RelayRig rig, string? sessionId = null, string? token = null) =>
        new()
        {
            ["type"] = "pw-ext-stop",
            ["protocolVersion"] = ChatFormat.ProtocolVersion,
            ["sessionId"] = sessionId ?? rig.SessionId,
            ["token"] = token ?? rig.Session.Token.Reveal(),
        };

    [Fact]
    public void CliRequest_BeforeAnyStop_IsRelayedToTheExtension()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));

        Assert.Single(rig.Sent(extension, Forward));
    }

    [Fact]
    public void CliRequest_AfterTheExtensionReportsStop_IsRefusedWithTheStopTextAndNeverForwarded()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(extension, Stop(rig));

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));
        rig.Post(cli, RelayRig.PwRequest("r-2", new JsonObject { ["verb"] = "tabs" }));

        var results = rig.Sent(cli, Result);
        Assert.Equal(2, results.Count);
        Assert.All(results, frame => Assert.Equal(RelayTexts.PwExtStopped, frame.GetProperty("error").GetString()));
        Assert.False(results[0].GetProperty("ok").GetBoolean());
        Assert.Empty(rig.Sent(extension, Forward));
    }

    [Fact]
    public void DgSiteRequest_AfterTheExtensionReportsStop_IsRefusedWithTheStopTextInAliveAndAskAndNeverForwarded()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension(verbs: new JsonArray([(JsonNode)"current", "dg-site"]));
        rig.Post(extension, Stop(rig));

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "dg-site", ["mode"] = "alive", ["session"] = "default" }));
        rig.Post(cli, RelayRig.PwRequest("r-2", new JsonObject { ["verb"] = "dg-site", ["mode"] = "ask", ["session"] = "default", ["url"] = "https://ehr.example.org", ["id"] = "0123456789abcdef", ["instance"] = 1 }));

        var results = rig.Sent(cli, Result);
        Assert.Equal(2, results.Count);
        Assert.All(results, frame => Assert.Equal(RelayTexts.PwExtStopped, frame.GetProperty("error").GetString()));
        Assert.Empty(rig.Sent(extension, Forward));
    }

    [Fact]
    public void Stop_FromACliSocket_IsIgnored()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, Stop(rig));

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));

        Assert.Single(rig.Sent(extension, Forward));
        Assert.Empty(rig.Sent(cli, Result));
    }

    [Fact]
    public void Stop_WithAWrongToken_IsRejectedToTheExtensionAndRevokesNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(extension, Stop(rig, token: "wrong"));
        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));

        Assert.Single(rig.Sent(extension, "error"));
        Assert.Single(rig.Sent(extension, Forward));
        Assert.Empty(rig.Sent(cli, Result));
    }

    [Fact]
    public void Stop_PairingTheSessionTokenWithAnotherSessionId_IsRejectedAndRevokesNothing()
    {
        using var rig = new RelayRig();
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(extension, Stop(rig, sessionId: Guid.NewGuid().ToString()));
        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));

        Assert.Single(rig.Sent(extension, "error"));
        Assert.Single(rig.Sent(extension, Forward));
    }

    [Fact]
    public void Revocation_IsDroppedWhenTheSessionCloses()
    {
        using var rig = new RelayRig();
        rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(extension, Stop(rig));
        Assert.Contains(rig.SessionId, rig.State.Relay.Revoked);

        rig.CloseSession();

        Assert.DoesNotContain(rig.SessionId, rig.State.Relay.Revoked);
    }

    [Fact]
    public void Stop_ReportedOnOneSession_DoesNotRefuseARequestOnAnotherSession()
    {
        using var rig = new RelayRig();
        var other = rig.Cli.Start("other", "/work/other");
        var cliOther = rig.OpenCliFor(other);
        var extensionOther = rig.OpenExtension(session: other);
        var extension = rig.OpenExtension();
        rig.Post(extension, Stop(rig));

        rig.Post(cliOther, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs" }));

        Assert.Single(rig.Sent(extensionOther, Forward));
        Assert.Empty(rig.Sent(cliOther, Result));
    }
}
