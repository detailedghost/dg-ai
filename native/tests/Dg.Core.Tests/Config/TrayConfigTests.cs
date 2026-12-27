using Dg.Core.Config;

namespace Dg.Core.Tests.Config;

public sealed class TrayConfigTests
{
    private static DgToml Parse(string text) => DgConfig.Parse(text, "config.toml").GetOrThrow();

    private static string Error(string text) => ConfigErrorText.Render(DgConfig.Parse(text, "config.toml").Error!);

    [Theory]
    [InlineData("")]
    [InlineData("[tray]\n")]
    public void Parse_NoTrayValues_GivesDgAndFull(string text)
    {
        var toml = Parse(text);

        Assert.Equal(TrayStyle.Dg, toml.TrayStyle);
        Assert.Equal(TrayMotion.Full, toml.TrayMotion);
    }

    [Fact]
    public void Parse_SystemAndStill_ReadsBoth()
    {
        var toml = Parse("[tray]\nstyle = \"system\"\nmotion = \"still\"\n");

        Assert.Equal(TrayStyle.System, toml.TrayStyle);
        Assert.Equal(TrayMotion.Still, toml.TrayMotion);
        Assert.Equal("system", toml.TrayStyle.Wire());
        Assert.Equal("still", toml.TrayMotion.Wire());
    }

    [Fact]
    public void Parse_UnknownStyle_NamesKeyValuesAndLineTwo()
    {
        Assert.Equal(
            "dg config: config.toml:2: tray.style must be dg or system, got \"native\". Next: run dg config edit.",
            Error("[tray]\nstyle = \"native\"\n")
        );
    }

    [Fact]
    public void Parse_UnknownMotion_NamesKeyAndValues()
    {
        Assert.Equal(
            "dg config: config.toml:2: tray.motion must be full or still, got \"slow\". Next: run dg config edit.",
            Error("[tray]\nmotion = \"slow\"\n")
        );
    }

    [Theory]
    [InlineData("[tray]\ncolor = \"red\"\n", "tray.color is not a dg config key. Next: run dg config edit.")]
    [InlineData("tray = \"x\"\n", "tray must be a table, got \"x\". Next: run dg config edit.")]
    [InlineData(
        "[tray]\nstyle = \"{{resolve:secretsmanager:x}}\"\n",
        "tray.style must not hold a {{resolve:...}} placeholder. Next: run dg config edit."
    )]
    public void Parse_BadTray_PointsToTheEditorOnly(string text, string expected) =>
        Assert.EndsWith(expected, Error(text));

    [Theory]
    [InlineData("[tray]\nstyle = \"DG\"\n", "tray.style must be dg or system, got \"DG\"")]
    [InlineData("[tray]\nstyle = 1\n", "tray.style must be dg or system, got 1")]
    [InlineData("[tray]\ncolor = \"red\"\n", "tray.color is not a dg config key.")]
    [InlineData("tray = \"x\"\n", "tray must be a table")]
    public void Parse_BadTray_FailsWithTheBunText(string text, string part) => Assert.Contains(part, Error(text));

    [Fact]
    public void Lookup_TrayKeys_GiveWireValues()
    {
        var toml = Parse("[tray]\nstyle = \"system\"\n");

        Assert.Equal("system", DgSettings.Lookup(toml, "tray.style"));
        Assert.Equal("full", DgSettings.Lookup(toml, "tray.motion"));
    }
}
