using System.Text;
using System.Text.Json.Nodes;
using Dg.Daemon.Relay;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Tests.Relay;

public sealed class PwExtPhiSitesTests
{
    private const string Phi = "https://chart.phi.test";
    private const string Other = "https://records.phi.test";
    private const string Forward = "pw-ext-browser-request";

    private static JsonArray Sites(params string[] sites) => new(sites.Select(site => (JsonNode)JsonValue.Create(site)!).ToArray());

    private static JsonNode? Sent(RelayRig rig, JsonObject? request, PhiSitesRead? configured)
    {
        rig.Rig.PwPhi = configured;
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        rig.Post(cli, RelayRig.PwRequest("r-1", request));
        var frames = rig.Sent(extension, Forward);
        return frames.Count == 0 ? null : JsonNode.Parse(frames[0].GetProperty("request").GetRawText());
    }

    [Fact]
    public void Request_WithNoList_GetsTheConfiguredList()
    {
        using var rig = new RelayRig();

        var request = Sent(rig, null, new PhiSitesRead([Phi], false));

        Assert.Equal([Phi], request!["phiSites"]!.AsArray().Select(site => site!.GetValue<string>()));
    }

    [Fact]
    public void Request_WithAnEmptyList_KeepsTheConfiguredSites()
    {
        using var rig = new RelayRig();

        var request = Sent(rig, new JsonObject { ["verb"] = "tabs", ["phiSites"] = Sites() }, new PhiSitesRead([Phi], false));

        Assert.Equal([Phi], request!["phiSites"]!.AsArray().Select(site => site!.GetValue<string>()));
    }

    [Fact]
    public void Request_WithOtherSites_AddsThemAfterTheConfiguredOnesWithoutRepeats()
    {
        using var rig = new RelayRig();

        var request = Sent(rig, new JsonObject { ["verb"] = "tabs", ["phiSites"] = Sites(Other, Phi) }, new PhiSitesRead([Phi], false));

        Assert.Equal([Phi, Other], request!["phiSites"]!.AsArray().Select(site => site!.GetValue<string>()));
    }

    [Fact]
    public void Request_KeepsItsOtherMembers()
    {
        using var rig = new RelayRig();

        var request = Sent(rig, new JsonObject { ["verb"] = "click", ["target"] = "#go" }, new PhiSitesRead([Phi], false));

        Assert.Equal("click", request!["verb"]!.GetValue<string>());
        Assert.Equal("#go", request["target"]!.GetValue<string>());
    }

    [Fact]
    public void Request_WithNothingListedAnywhere_IsSentAsReceived()
    {
        using var rig = new RelayRig();

        var request = Sent(rig, null, new PhiSitesRead([], false));

        Assert.Null(request!["phiSites"]);
    }

    [Fact]
    public void Request_WithNoReadAtAll_IsRefusedAndNothingIsForwarded()
    {
        using var rig = new RelayRig();
        rig.Rig.PwPhi = null;
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.Empty(rig.Sent(extension, Forward));
        Assert.Equal(PwExtRelay.PhiConfigUnreadable, Assert.Single(rig.Sent(cli, "cli-pw-ext-result")).GetProperty("error").GetString());
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public void Request_WithDeeplyNestedArguments_IsForwarded(bool listed)
    {
        using var rig = new RelayRig();
        rig.Rig.PwPhi = new PhiSitesRead(listed ? [Phi] : [], false);
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var nested = new string('[', 200) + new string(']', 200);

        rig.PostText(cli, """{"type":"cli-pw-ext-request","requestId":"r-1","timeoutMs":60000,"request":{"verb":"call","tool":"search","args":{"deep":""" + nested + "}}}");

        var sent = Assert.Single(rig.Rig.Effects.OfType<SendFrame>(), send => send.SocketId == extension && Encoding.UTF8.GetString(send.Payload.Span).Contains(Forward, StringComparison.Ordinal));
        var text = Encoding.UTF8.GetString(sent.Payload.Span);
        Assert.Contains(nested, text, StringComparison.Ordinal);
        Assert.Equal(listed, text.Contains(Phi, StringComparison.Ordinal));
    }

    [Theory]
    [InlineData("""[1,"x"]""")]
    [InlineData("""[["x"],"y"]""")]
    public void Request_WithAnEarlierListThatHoldsNoText_KeepsTheLastOne(string earlier)
    {
        using var rig = new RelayRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.PostText(cli, $$$"""{"type":"cli-pw-ext-request","requestId":"r-1","timeoutMs":60000,"request":{"verb":"tabs","phiSites":{{{earlier}}},"phiSites":["{{{Other}}}"]}}""");

        var request = JsonNode.Parse(Assert.Single(rig.Sent(extension, Forward)).GetProperty("request").GetRawText());
        Assert.Equal([Phi, Other], request!["phiSites"]!.AsArray().Select(site => site!.GetValue<string>()));
    }

    [Fact]
    public void Request_WithTwoSiteLists_UsesOnlyTheLastOne()
    {
        using var rig = new RelayRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.PostText(cli, """{"type":"cli-pw-ext-request","requestId":"r-1","timeoutMs":60000,"request":{"verb":"tabs","phiSites":["not a site"],"phiSites":["https://records.phi.test"]}}""");

        var request = JsonNode.Parse(Assert.Single(rig.Sent(extension, Forward)).GetProperty("request").GetRawText());
        Assert.Equal([Phi, Other], request!["phiSites"]!.AsArray().Select(site => site!.GetValue<string>()));
    }

    [Fact]
    public void Request_WhenTheConfigCannotBeRead_IsRefusedAndNothingIsForwarded()
    {
        using var rig = new RelayRig();
        rig.Rig.PwPhi = new PhiSitesRead([], true);
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();

        rig.Post(cli, RelayRig.PwRequest("r-1"));

        Assert.Empty(rig.Sent(extension, Forward));
        var result = Assert.Single(rig.Sent(cli, "cli-pw-ext-result"));
        Assert.Equal(PwExtRelay.PhiConfigUnreadable, result.GetProperty("error").GetString());
    }

    [Fact]
    public void Request_WhenTheConfiguredListRepeatsASite_CountsItOnce()
    {
        using var rig = new RelayRig();
        var configured = Enumerable.Range(0, 255).Select(n => $"https://s{n}.phi.test").Append("https://s0.phi.test").ToArray();

        var request = Sent(rig, new JsonObject { ["verb"] = "tabs", ["phiSites"] = Sites(Other) }, new PhiSitesRead(configured, false));

        Assert.Equal([.. configured[..255], Other], request!["phiSites"]!.AsArray().Select(site => site!.GetValue<string>()));
    }

    [Fact]
    public void Request_WhenTheMergedListIsTooLong_IsRefused()
    {
        using var rig = new RelayRig();
        rig.Rig.PwPhi = new PhiSitesRead([Phi], false);
        var cli = rig.OpenCli();
        var extension = rig.OpenExtension();
        var many = Sites(Enumerable.Range(0, 256).Select(n => $"https://s{n}.phi.test").ToArray());

        rig.Post(cli, RelayRig.PwRequest("r-1", new JsonObject { ["verb"] = "tabs", ["phiSites"] = many }));

        Assert.Empty(rig.Sent(extension, Forward));
        Assert.Equal(PwExtRelay.PhiTooMany, Assert.Single(rig.Sent(cli, "cli-pw-ext-result")).GetProperty("error").GetString());
    }
}
