using Dg.Core.Config;

namespace Dg.Core.Tests.Config;

public sealed class PwBloodConfigTests
{
    private static DgToml Parse(string text) => DgConfig.Parse(text, "config.toml").GetOrThrow();

    [Theory]
    [InlineData("", true)]
    [InlineData("[pw]\n", true)]
    [InlineData("[pw]\nblood = false\n", false)]
    [InlineData("[pw]\nblood = true\n", true)]
    public void Parse_PwBlood_ReadsTheBooleanWithADefaultOfTrue(string text, bool expected)
    {
        Assert.Equal(expected, Parse(text).PwBlood);
    }

    [Fact]
    public void Parse_PwBloodNotABoolean_GivesTheSameErrorTextAsBun()
    {
        var result = DgConfig.Parse("[pw]\nblood = \"yes\"\n", "config.toml");

        Assert.False(result.IsOk);
        Assert.Equal(
            "dg config: config.toml:2: pw.blood must be a boolean, got \"yes\". Next: run dg config edit, or dg config set pw.blood <value>.",
            ConfigErrorText.Render(result.Error!)
        );
    }

    [Fact]
    public void Defaults_PwBlood_IsTrueAndListedDirectlyAfterPhiSites()
    {
        Assert.Equal(true, ConfigRules.Defaults["pw.blood"]);
        Assert.Equal(Array.IndexOf(ConfigRules.DefaultKeys, "pw.phi_sites") + 1, Array.IndexOf(ConfigRules.DefaultKeys, "pw.blood"));
    }

    [Theory]
    [InlineData("", null, true)]
    [InlineData("[pw]\nblood = false\n", null, false)]
    [InlineData("[pw]\nblood = true\n", "0", false)]
    [InlineData("[pw]\nblood = false\n", "1", true)]
    public void Settings_PwBlood_EnvVarBeatsTheFileAndTheFileBeatsTheDefault(string text, string? envValue, bool expected)
    {
        var env = new Dictionary<string, string?>();
        if (envValue is not null)
            env["DG_PW_BLOOD"] = envValue;
        var settings = new DgSettings(Parse(text), env);

        Assert.Equal(expected, settings.Bool("pw.blood", envVar: "DG_PW_BLOOD").GetOrThrow());
    }
}
