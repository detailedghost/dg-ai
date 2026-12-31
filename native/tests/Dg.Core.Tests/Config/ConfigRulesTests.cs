using Dg.Core.Config;

namespace Dg.Core.Tests.Config;

public sealed class ConfigRulesTests
{
    private const int ParseCeilingBytes = 11_800;
    private const int KeyCheckCeilingBytes = 16;

    private const string Sample =
        """
        [front]
        enabled = true
        [hooks.spelling]
        locale = "en-US"
        [refs]
        default_repo = "a/b"
        [refs.aliases]
        x = "y"
        [plugins.a]
        enabled = true
        [plugins.a.settings]
        k = "v"

        """;

    [Fact]
    public void Defaults_TrayKeys_HoldDocumentedValues()
    {
        Assert.Equal("dg", ConfigRules.Defaults["tray.style"]);
        Assert.Equal("full", ConfigRules.Defaults["tray.motion"]);
    }

    [Fact]
    public void DefaultKeys_BloodAndTrayKeys_FollowPhiSitesInOrder()
    {
        var at = Array.IndexOf(ConfigRules.DefaultKeys, "pw.phi_sites");

        Assert.Equal(["pw.phi_sites", "pw.blood", "tray.style", "tray.motion"], ConfigRules.DefaultKeys[at..(at + 4)]);
    }

    [Theory]
    [InlineData("inbox.gmail.clientSecret", true)]
    [InlineData("plugins.a.settings.token", true)]
    [InlineData("plugins.a.settings.nested.apiKey", true)]
    [InlineData("plugins.a.settings.PASSWORD", true)]
    [InlineData("plugins..settings.token", true)]
    [InlineData("plugins.a.settings.name", false)]
    [InlineData("plugins.a.settings", false)]
    [InlineData("plugins.a.settings.", false)]
    [InlineData("plugins.a.enabled.token", false)]
    [InlineData("plugins.a.b.settings.token", false)]
    [InlineData("plugins.settings.x.token", false)]
    [InlineData("plugins", false)]
    [InlineData("plugins.a", false)]
    [InlineData("browser.token", false)]
    [InlineData("", false)]
    public void IsSecretKey_Key_MatchesPluginSettingSecretNames(string key, bool expected) =>
        Assert.Equal(expected, ConfigRules.IsSecretKey(key));

    [Theory]
    [InlineData("plugins.a.settings", true)]
    [InlineData("plugins.a.settings.k", true)]
    [InlineData("plugins.a.b.settings.k", false)]
    [InlineData("plugins.a", false)]
    [InlineData("plugins", false)]
    [InlineData("hooks.a.settings.k", false)]
    public void IsPluginSetting_Key_RequiresSettingsAsThirdPart(string key, bool expected) =>
        Assert.Equal(expected, ConfigRules.IsPluginSetting(key));

    [Theory]
    [InlineData("a.b", false)]
    [InlineData("install.cli_only", false)]
    [InlineData("", true)]
    [InlineData("a..b", true)]
    [InlineData(".a", true)]
    [InlineData("a.", true)]
    [InlineData("a.__proto__", true)]
    [InlineData("constructor.a", true)]
    [InlineData("a.prototype.b", true)]
    [InlineData("a.constructors", false)]
    public void IsInvalid_Key_RejectsEmptyAndUnsafeParts(string key, bool expected) =>
        Assert.Equal(expected, ConfigRules.IsInvalid(key));

    [Fact]
    public void KeyChecks_RepeatedCalls_AllocateNothing()
    {
        var bytes = AllocationProbe.BytesPerOp(() =>
        {
            ConfigRules.IsSecretKey("plugins.a.settings.nested.apiKey");
            ConfigRules.IsSecretKey("front.enabled");
            ConfigRules.IsInvalid("plugins.a.settings.nested.apiKey");
            ConfigRules.IsPluginSetting("plugins.a.settings.nested.apiKey");
        });

        Assert.True(bytes <= KeyCheckCeilingBytes, $"key checks allocated {bytes} B/op");
    }

    [Fact]
    public void Parse_SmallConfig_StaysUnderParseBudget()
    {
        var bytes = AllocationProbe.BytesPerOp(() => DgConfig.Parse(Sample, "config.toml"), 200);

        Assert.True(bytes <= ParseCeilingBytes, $"DgConfig.Parse allocated {bytes} B/op");
    }
}
