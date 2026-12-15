using Dg.Core.Config;

namespace Dg.Core.Tests.Config;

public sealed class DaemonNativeConfigTests
{
    private static DgToml Parse(string text) => DgConfig.Parse(text, "config.toml").GetOrThrow();

    [Fact]
    public void Parse_NoDaemonTable_DefaultsDaemonNativeToTrue()
    {
        Assert.True(Parse("").DaemonNative);
    }

    [Theory]
    [InlineData("[daemon]\nnative = false\n", false)]
    [InlineData("[daemon]\nnative = true\n", true)]
    [InlineData("[daemon]\n", true)]
    public void Parse_DaemonNative_ReadsTheBoolean(string text, bool expected)
    {
        Assert.Equal(expected, Parse(text).DaemonNative);
    }

    [Fact]
    public void Parse_DaemonNativeNotABoolean_GivesTheSameErrorTextAsBun()
    {
        var result = DgConfig.Parse("[daemon]\nnative = \"yes\"\n", "config.toml");

        Assert.False(result.IsOk);
        Assert.Equal(
            "dg config: config.toml:2: daemon.native must be a boolean, got \"yes\". Next: run dg config edit, or dg config set daemon.native <value>.",
            ConfigErrorText.Render(result.Error!)
        );
    }

    [Fact]
    public void Parse_UnknownDaemonKey_IsNotADgConfigKey()
    {
        var result = DgConfig.Parse("[daemon]\nspeed = 1\n", "config.toml");

        Assert.False(result.IsOk);
        Assert.StartsWith("dg config: config.toml:2: daemon.speed is not a dg config key.", ConfigErrorText.Render(result.Error!), StringComparison.Ordinal);
    }

    [Fact]
    public void Defaults_DaemonNative_IsTrueAndListedAmongTheDefaultKeys()
    {
        Assert.Equal(true, ConfigRules.Defaults["daemon.native"]);
        Assert.Contains("daemon.native", ConfigRules.DefaultKeys);
    }

    [Theory]
    [InlineData("", true)]
    [InlineData("[daemon]\nnative = false\n", false)]
    public void Settings_DaemonNative_ReadsTheKeyWithADefaultOfTrue(string text, bool expected)
    {
        var settings = new DgSettings(Parse(text), new Dictionary<string, string?>());

        Assert.Equal(expected, settings.Bool("daemon.native").GetOrThrow());
    }

    [Fact]
    public void Settings_DaemonNativeWithAnEnvVar_LetsTheEnvVarWin()
    {
        var settings = new DgSettings(Parse("[daemon]\nnative = false\n"), new Dictionary<string, string?> { ["DG_DAEMON_NATIVE"] = "1" });

        Assert.True(settings.Bool("daemon.native", envVar: "DG_DAEMON_NATIVE").GetOrThrow());
    }
}
