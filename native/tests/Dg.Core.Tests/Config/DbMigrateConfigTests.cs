using Dg.Core.Config;

namespace Dg.Core.Tests.Config;

public sealed class DbMigrateConfigTests
{
    private static DgToml Parse(string text) => DgConfig.Parse(text, "config.toml").GetOrThrow();

    [Theory]
    [InlineData("", true)]
    [InlineData("[db]\n", true)]
    [InlineData("[db]\nmigrate = false\n", false)]
    [InlineData("[db]\nmigrate = true\n", true)]
    public void Parse_DbMigrate_ReadsTheBooleanWithADefaultOfTrue(string text, bool expected)
    {
        Assert.Equal(expected, Parse(text).DbMigrate);
    }

    [Fact]
    public void Parse_DbMigrateNotABoolean_GivesTheSameErrorTextAsBun()
    {
        var result = DgConfig.Parse("[db]\nmigrate = \"yes\"\n", "config.toml");

        Assert.False(result.IsOk);
        Assert.Equal(
            "dg config: config.toml:2: db.migrate must be a boolean, got \"yes\". Next: run dg config edit, or dg config set db.migrate <value>.",
            ConfigErrorText.Render(result.Error!)
        );
    }

    [Fact]
    public void Parse_UnknownDbKey_IsNotADgConfigKey()
    {
        var result = DgConfig.Parse("[db]\nspeed = 1\n", "config.toml");

        Assert.False(result.IsOk);
        Assert.StartsWith("dg config: config.toml:2: db.speed is not a dg config key.", ConfigErrorText.Render(result.Error!), StringComparison.Ordinal);
    }

    [Fact]
    public void Defaults_DbMigrate_IsTrueAndListedAmongTheDefaultKeys()
    {
        Assert.Equal(true, ConfigRules.Defaults["db.migrate"]);
        Assert.Contains("db.migrate", ConfigRules.DefaultKeys);
    }

    [Theory]
    [InlineData("", null, true)]
    [InlineData("[db]\nmigrate = false\n", null, false)]
    [InlineData("[db]\nmigrate = true\n", "0", false)]
    [InlineData("", "0", false)]
    [InlineData("[db]\nmigrate = false\n", "1", true)]
    [InlineData("[db]\nmigrate = false\n", "TRUE", true)]
    [InlineData("[db]\nmigrate = true\n", "Off", false)]
    public void Settings_DbMigrate_EnvVarBeatsTheFileAndTheFileBeatsTheDefault(string text, string? envValue, bool expected)
    {
        var env = new Dictionary<string, string?>();
        if (envValue is not null)
            env["DG_DB_MIGRATE"] = envValue;
        var settings = new DgSettings(Parse(text), env);

        Assert.Equal(expected, settings.Bool("db.migrate", envVar: "DG_DB_MIGRATE").GetOrThrow());
    }

    [Theory]
    [InlineData("maybe")]
    [InlineData("")]
    public void Settings_DbMigrateWithAnInvalidEnvVar_FailsWithTheBunText(string envValue)
    {
        var settings = new DgSettings(Parse(""), new Dictionary<string, string?> { ["DG_DB_MIGRATE"] = envValue });

        var result = settings.Bool("db.migrate", envVar: "DG_DB_MIGRATE");

        Assert.False(result.IsOk);
        Assert.Equal(
            "dg config: DG_DB_MIGRATE must be true or false (or 1, 0, yes, no, on, off). Next: fix or unset DG_DB_MIGRATE.",
            ConfigErrorText.Render(result.Error!)
        );
    }
}
