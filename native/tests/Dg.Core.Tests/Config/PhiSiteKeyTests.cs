using Dg.Core.Config;

namespace Dg.Core.Tests.Config;

public sealed class PhiSiteKeyTests
{
    private static bool Accepts(string key) => DgConfig.Parse($"[pw]\nphi_sites = [\"{key}\"]\n", "config.toml").IsOk;

    [Theory]
    [InlineData("https://example.org")]
    [InlineData("http://example.org:8080")]
    [InlineData("http://[::1]")]
    [InlineData("http://[::1]:3000")]
    [InlineData("http://127.0.0.1")]
    [InlineData("https://xn--bcher-kva.example")]
    public void Parse_KeyThatTheTsRuleAccepts_IsAccepted(string key) => Assert.True(Accepts(key));

    [Theory]
    [InlineData("https://example.org:443")]
    [InlineData("http://example.org:80")]
    [InlineData("https://:")]
    [InlineData("http://[")]
    [InlineData("http://[0:0::1]")]
    [InlineData("http://[::ffff:1.2.3.4]")]
    [InlineData("https://127.1")]
    [InlineData("https://1")]
    [InlineData("https://0x7f.1")]
    [InlineData("https://example.org:")]
    [InlineData("https://example.org:99999")]
    [InlineData("https://a.org:08080")]
    [InlineData("http://:8080")]
    [InlineData("https://a:b:c")]
    [InlineData("https://Example.org")]
    [InlineData("https://a_b.org")]
    [InlineData("https://example.org.")]
    [InlineData("https://.")]
    [InlineData("https://example.org:0")]
    [InlineData("http://[::1]:0")]
    [InlineData("https://a..b")]
    [InlineData("https://-a.org")]
    [InlineData("https://a-.org")]
    [InlineData("https://a.-b.org")]
    [InlineData("https://a.b-.org")]
    [InlineData("https://.a.org")]
    public void Parse_KeyThatTheTsRuleRefuses_IsRefused(string key) => Assert.False(Accepts(key));

    [Fact]
    public void Parse_ExactlyMaxSites_IsAccepted() => Assert.True(Config(256).IsOk);

    [Fact]
    public void Parse_OneOverMaxSites_IsRefused()
    {
        var result = Config(257);

        Assert.False(result.IsOk);
        Assert.Contains("pw.phi_sites holds more than 256 site keys", ConfigErrorText.Render(result.Error!));
    }

    [Fact]
    public void Parse_ExactlyMaxRuleBytes_IsAccepted() => Assert.True(Config(FullList("http://[::12]")).IsOk);

    [Fact]
    public void Parse_OneOverMaxRuleBytes_IsRefusedWithBunsText()
    {
        var result = Config(FullList("http://[::123]"));

        Assert.False(result.IsOk);
        Assert.Equal(
            "dg config: config.toml:2: pw.phi_sites needs 130945 bytes to block its hosts in a browser, and the limit is 130944. Next: run dg config edit, or dg config set pw.phi_sites <value>.",
            ConfigErrorText.Render(result.Error!)
        );
    }

    [Fact]
    public void Parse_AHostListedAgainWithAnotherSchemeOrPort_CountsItsRulesOnce() =>
        Assert.True(Config([.. FullList("http://[::12]"), $"http://{Host(0, 253)}:8080", "https://[::1]:3000"]).IsOk);

    [Fact]
    public void Parse_AnIpv4Host_CountsItsThreeRules()
    {
        string[] full = [.. Enumerable.Range(0, 120).Select(n => $"https://{Host(n, 253)}"), $"https://{Host(120, 253)}"];

        Assert.True(Config([.. full, .. Ipv4(6)]).IsOk);
        Assert.Contains("needs 130955 bytes", ConfigErrorText.Render(Config([.. full, .. Ipv4(7)]).Error!), StringComparison.Ordinal);
    }

    private static IEnumerable<string> Ipv4(int count) => Enumerable.Range(1, count).Select(n => $"http://10.0.0.{n}");

    private static string Host(int number, int length)
    {
        var host = $"h{number}".PadRight(length, 'a').ToCharArray();
        for (var at = 63; at < length; at += 64)
            host[at] = '.';
        return new string(host);
    }

    private static string[] FullList(string last) =>
        [.. Enumerable.Range(0, 120).Select(n => $"https://{Host(n, 253)}"), $"https://{Host(120, 177)}", $"https://{Host(121, 177)}", "http://[::1]", last];

    private static ConfigResult<DgToml> Config(int count) => Config(Enumerable.Range(0, count).Select(i => $"https://h{i}.org"));

    private static ConfigResult<DgToml> Config(IEnumerable<string> sites) =>
        DgConfig.Parse($"[pw]\nphi_sites = [{string.Join(", ", sites.Select(site => $"\"{site}\""))}]\n", "config.toml");
}
