using Dg.Core.Paths;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Gate;

public sealed class DbMigrateGateTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-gate-").FullName;
    private readonly Dictionary<string, string?> _env;

    public DbMigrateGateTests()
    {
        foreach (var sub in new[] { "home", "dg", "run" })
            Directory.CreateDirectory(Path.Combine(_root, sub));
        _env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = Path.Combine(_root, "home"),
            ["DG_HOME"] = Path.Combine(_root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(_root, "home", ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(_root, "home", ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(_root, "home", ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(_root, "home", ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(_root, "run"),
        };
        Paths = DgPaths.Resolve(new DgPathSeams(OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux, Path.Combine(_root, "home"), _root, _env)).GetOrThrow();
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private DgPaths Paths { get; }

    private void Config(string text)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(Paths.ConfigTomlPath)!);
        File.WriteAllText(Paths.ConfigTomlPath, text);
    }

    private Dictionary<string, string?> With(string? gate)
    {
        var env = new Dictionary<string, string?>(_env, StringComparer.Ordinal);
        if (gate is not null)
            env[DbMigrateGate.Variable] = gate;
        return env;
    }

    [Fact]
    public void IsOn_NoEnvAndNoConfigFile_IsOn() => Assert.True(DbMigrateGate.IsOn(Paths, With(null)));

    [Fact]
    public void IsOn_ConfigPathIsAFolder_IsOffAsInBun()
    {
        Directory.CreateDirectory(Paths.ConfigTomlPath);

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Fact]
    public void IsOn_ConfigFolderIsAFile_IsOn()
    {
        File.WriteAllText(Path.GetDirectoryName(Paths.ConfigTomlPath)!, "");

        Assert.True(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Fact]
    public void IsOn_ConfigIsALinkToNothing_IsOff()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        Directory.CreateDirectory(Path.GetDirectoryName(Paths.ConfigTomlPath)!);
        File.CreateSymbolicLink(Paths.ConfigTomlPath, Path.Combine(_root, "missing.toml"));

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
        Assert.True(DbMigrateGate.IsOn(Paths, With("1")));
    }

    [Fact]
    public void IsOn_ConfigFolderIsALinkToNothing_IsOff()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        var folder = Path.GetDirectoryName(Paths.ConfigTomlPath)!;
        Directory.CreateDirectory(Path.GetDirectoryName(folder)!);
        Directory.CreateSymbolicLink(folder, Path.Combine(_root, "missing-config"));

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Fact]
    public void IsOn_ConfigIsALinkThroughAFile_IsOff()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        File.WriteAllText(Path.Combine(_root, "plain"), "");
        Directory.CreateDirectory(Path.GetDirectoryName(Paths.ConfigTomlPath)!);
        File.CreateSymbolicLink(Paths.ConfigTomlPath, Path.Combine(_root, "plain", "missing.toml"));

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Fact]
    public void IsOn_ConfigFolderIsALinkThroughAFile_IsOff()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symbolic links need a privilege on Windows");
        File.WriteAllText(Path.Combine(_root, "plain"), "");
        var folder = Path.GetDirectoryName(Paths.ConfigTomlPath)!;
        Directory.CreateDirectory(Path.GetDirectoryName(folder)!);
        Directory.CreateSymbolicLink(folder, Path.Combine(_root, "plain", "missing-config"));

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Fact]
    public void IsOn_ConfigWithNoDbSection_IsOn()
    {
        Config("[daemon]\nnative = true\n");

        Assert.True(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Fact]
    public void IsOn_ConfigSaysFalse_IsOff()
    {
        Config("[db]\nmigrate = false\n");

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
    }

    [Theory]
    [InlineData("0")]
    [InlineData("false")]
    public void IsOn_EnvZeroOrFalse_IsOffEvenWhenConfigSaysTrue(string value)
    {
        Config("[db]\nmigrate = true\n");

        Assert.False(DbMigrateGate.IsOn(Paths, With(value)));
    }

    [Fact]
    public void IsOn_EnvOneBeatsConfigFalse()
    {
        Config("[db]\nmigrate = false\n");

        Assert.True(DbMigrateGate.IsOn(Paths, With("1")));
    }

    [Theory]
    [InlineData("maybe")]
    [InlineData("")]
    public void IsOn_EnvThatDoesNotParse_IsOff(string value) => Assert.False(DbMigrateGate.IsOn(Paths, With(value)));

    [Fact]
    public void IsOn_ConfigThatDoesNotParse_IsOff()
    {
        Config("[db]\nmigrate = \"yes\"\n");

        Assert.False(DbMigrateGate.IsOn(Paths, With(null)));
    }
}
