using System.Runtime.Versioning;
using Dg.Core.Abstractions;
using Dg.Core.Files;
using Dg.Core.Output;

namespace Dg.Config.Tests;

public sealed class ConfigCommandTests
{
    [Fact]
    public void Create_Returns_FourMultiWordCommands()
    {
        var names = ConfigCommands
            .Create(
                new Dictionary<string, string?>(),
                new OutputWriter(Stream.Null),
                new OutputWriter(Stream.Null)
            )
            .Select(static c => c.Name)
            .Order()
            .ToArray();
        Assert.Equal(["config doctor", "config get", "config list", "config set"], names);
    }

    [Fact]
    public async Task Set_WhenAnotherWriterHoldsTheLock_KeepsWhatItWrote()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[install]\ncli_only = false\n");
        var folder = Path.Combine(home.Path, "config");
        var held = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var other = Task.Run(
            () => InstallLock.With(
                folder,
                () =>
                {
                    held.SetResult();
                    Thread.Sleep(300);
                    File.WriteAllText(Path.Combine(folder, "config.toml"), "[install]\ncli_only = true\n");
                    return 0;
                },
                new InstallLockOptions { FileName = ".config.lock" }
            ),
            TestContext.Current.CancellationToken
        );
        await held.Task;

        var run = home.Run("config", "set", "pw.mode", "local");
        await other;

        Assert.Equal(0, run.Exit);
        Assert.Contains("cli_only = true", run.File);
        Assert.Contains("mode = \"local\"", run.File);
    }

    [Fact]
    public void List_WithNoFile_PrintsEffectiveDefaults()
    {
        using var home = new TempHome();

        var run = home.Run("config", "list");

        Assert.Equal(0, run.Exit);
        Assert.Equal(
            "pw.mode = auto\npw.phi_sites = []\npw.blood = true\ntray.style = dg\ntray.motion = full\nfront.enabled = true\nphone.native = true\ndaemon.native = true\ndb.migrate = true\ninstall.cli_only = false\n"
                + "ssms.allow_send = false\nssms.google.send_enabled = false\nplugins.notify.settings.enabled = true\n",
            run.Stdout
        );
    }

    [Fact]
    public void List_WithFile_AddsAliasesAndPluginsAfterDefaults()
    {
        using var home = new TempHome();
        home.Write(
            "config/config.toml",
            "[pw]\nmode = \"ext\"\nphi_sites = [\"https://a.org\"]\n[refs]\ndefault_repo = \"o/r\"\n"
                + "[refs.aliases]\napp = \"o/app\"\n[plugins.x]\nsource = \"./x\"\n"
        );

        var run = home.Run("config", "list");

        Assert.Equal(
            "pw.mode = ext\npw.phi_sites = [\"https://a.org\"]\npw.blood = true\ntray.style = dg\ntray.motion = full\nfront.enabled = true\nphone.native = true\ndaemon.native = true\ndb.migrate = true\ninstall.cli_only = false\n"
                + "ssms.allow_send = false\nssms.google.send_enabled = false\nplugins.notify.settings.enabled = true\n"
                + "refs.default_repo = o/r\nrefs.aliases.app = o/app\n"
                + "plugins.x.enabled = true\nplugins.x.fail_closed = false\nplugins.x.source = ./x\n",
            run.Stdout
        );
    }

    [Fact]
    public void List_InvalidFile_PrintsErrorAndExitsOne()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[nope]\nx = 1\n");

        var run = home.Run("config", "list");

        Assert.Equal(1, run.Exit);
        Assert.Equal(
            "dg: dg config: <home>/config/config.toml:1: nope is not a dg config section. "
                + "Next: run dg config edit, or dg config set <section>.<key> <value>.\n",
            run.Stderr
        );
    }

    [Fact]
    public void Doctor_ValidFile_ReportsValid()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[install]\ncli_only = true\n");

        var run = home.Run("config", "doctor");

        Assert.Equal(0, run.Exit);
        Assert.Equal("<home>/config/config.toml is valid\n", run.Stdout);
    }

    [Fact]
    public void Doctor_NoFile_ReportsDefaultsInUse()
    {
        using var home = new TempHome();

        var run = home.Run("config", "doctor");

        Assert.Equal(0, run.Exit);
        Assert.Equal("<home>/config/config.toml does not exist; defaults apply\n", run.Stdout);
    }

    [Fact]
    public void Doctor_InvalidFile_PrintsErrorAndExitsOne()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[pw]\nmode = \"loud\"\n");

        var run = home.Run("config", "doctor");

        Assert.Equal(1, run.Exit);
        Assert.StartsWith("dg: dg config: <home>/config/config.toml:2: pw.mode must be", run.Stderr);
    }

    [Fact]
    public void Doctor_LegacySourceWithoutFile_SignalsNotNative()
    {
        using var home = new TempHome();
        home.Write("config/cli-only", "");

        Assert.Equal(ExitCodes.NotNative, home.Run("config", "doctor").Exit);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Set_NewFile_CreatesItOwnerOnly()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new TempHome();

        var run = home.Run("config", "set", "install.cli_only", "true");

        Assert.Equal(0, run.Exit);
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(home.ConfigFile));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Set_ExistingFile_KeepsItsMode()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new TempHome();
        home.Write("config/config.toml", "[install]\ncli_only = false\n");
        File.SetUnixFileMode(home.ConfigFile, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead);

        var run = home.Run("config", "set", "install.cli_only", "true");

        Assert.Equal(0, run.Exit);
        Assert.Equal(
            UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead,
            File.GetUnixFileMode(home.ConfigFile)
        );
    }

    [Fact]
    public void Set_Invalid_LeavesFileBytesUnchanged()
    {
        using var home = new TempHome();
        const string original = "[install]\ncli_only = true\n";
        home.Write("config/config.toml", original);

        var run = home.Run("config", "set", "pw.mode", "loud");

        Assert.Equal(1, run.Exit);
        Assert.Contains("pw.mode must be", run.Stderr);
        Assert.Equal(original, File.ReadAllText(home.ConfigFile));
    }

    [Theory]
    [InlineData("tray.style", "dg")]
    [InlineData("tray.motion", "full")]
    public void Get_TrayKeyWithNoFile_PrintsDefault(string key, string expected)
    {
        using var home = new TempHome();

        var run = home.Run("config", "get", key);

        Assert.Equal(0, run.Exit);
        Assert.Equal($"{expected}\n", run.Stdout);
    }

    [Fact]
    public void Set_NoticeSwitchThatIsNotABoolean_FailsAndWritesNoFile()
    {
        using var home = new TempHome();

        var run = home.Run("config", "set", "plugins.notify.settings.enabled", "flase");

        Assert.Equal(1, run.Exit);
        Assert.Contains("plugins.notify.settings.enabled must be a boolean", run.Stderr);
        Assert.False(File.Exists(home.ConfigFile));
    }

    [Fact]
    public void Get_NoticeSwitchWithNoFile_PrintsTrue()
    {
        using var home = new TempHome();

        var run = home.Run("config", "get", "plugins.notify.settings.enabled");

        Assert.Equal(0, run.Exit);
        Assert.Equal("true\n", run.Stdout);
    }

    [Fact]
    public void List_NoticeSwitchOff_PrintsFalse()
    {
        using var home = new TempHome();

        var set = home.Run("config", "set", "plugins.notify.settings.enabled", "false");
        var run = home.Run("config", "list");

        Assert.Equal(0, set.Exit);
        Assert.Contains("plugins.notify.settings.enabled = false\n", run.Stdout);
    }

    [Fact]
    public void Get_TrayKeysFromFile_PrintValuesAndPwModeStillReads()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[tray]\nstyle = \"system\"\nmotion = \"still\"\n");

        Assert.Equal("system\n", home.Run("config", "get", "tray.style").Stdout);
        Assert.Equal("still\n", home.Run("config", "get", "tray.motion").Stdout);
        var pw = home.Run("config", "get", "pw.mode");
        Assert.Equal(0, pw.Exit);
        Assert.Equal("auto\n", pw.Stdout);
    }

    [Fact]
    public void Doctor_OnlyTraySection_ReportsValid()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[tray]\nstyle = \"system\"\n");

        var run = home.Run("config", "doctor");

        Assert.Equal(0, run.Exit);
        Assert.Equal("<home>/config/config.toml is valid\n", run.Stdout);
    }

    [Theory]
    [InlineData("tray.style", "system")]
    [InlineData("tray.motion", "still")]
    public void Set_TrayKey_RefusesWithOneLineAndNoFile(string key, string value)
    {
        using var home = new TempHome();

        var run = home.Run("config", "set", key, value);

        Assert.Equal(1, run.Exit);
        Assert.Equal("", run.Stdout);
        Assert.Equal($"dg: dg config: {key} cannot be set in this release. Next: update dg.\n", run.Stderr);
        Assert.False(File.Exists(home.ConfigFile));
    }

    [Fact]
    public void Set_TrayKeyWithNoValue_RefusesBeforeTheValueCheck()
    {
        using var home = new TempHome();

        var run = home.Run("config", "set", "tray.style");

        Assert.Equal(1, run.Exit);
        Assert.Contains("tray.style cannot be set in this release", run.Stderr);
        Assert.DoesNotContain("set needs a value", run.Stderr);
    }

    [Fact]
    public void Set_TrayKeyWithUnparsableFile_RefusesBeforeReadingIt()
    {
        using var home = new TempHome();
        home.Write("config/config.toml", "[tray\n");

        var run = home.Run("config", "set", "tray.motion", "still");

        Assert.Equal(1, run.Exit);
        Assert.Equal("dg: dg config: tray.motion cannot be set in this release. Next: update dg.\n", run.Stderr);
        Assert.Equal("[tray\n", File.ReadAllText(home.ConfigFile));
    }

    [Theory]
    [InlineData("tray.color", "tray.color is not a dg config key")]
    [InlineData("tray", "tray is not a dg config key")]
    public void Set_UnknownTrayName_ExitsOneAndWritesNothing(string key, string text)
    {
        using var home = new TempHome();

        var run = home.Run("config", "set", key, "x");

        Assert.Equal(1, run.Exit);
        Assert.Contains(text, run.Stderr);
        Assert.False(File.Exists(home.ConfigFile));
    }

    [Fact]
    public void Get_UnknownTrayKey_ExitsOneAndNamesIt()
    {
        using var home = new TempHome();

        var run = home.Run("config", "get", "tray.color");

        Assert.Equal(1, run.Exit);
        Assert.Contains("tray.color", run.Stderr);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void TrayVerbs_ReadOnlyConfigFolder_ShowNoWriteErrorAndKeepTheBytes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new TempHome();
        const string original = "[tray]\nstyle = \"system\"\n";
        home.Write("config/config.toml", original);
        var folder = Path.GetDirectoryName(home.ConfigFile)!;
        File.SetUnixFileMode(home.ConfigFile, UnixFileMode.UserRead);
        File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            var runs = new[]
            {
                home.Run("config", "set", "tray.style", "dg"),
                home.Run("config", "set", "tray.motion", "still"),
                home.Run("config", "get", "tray.style"),
                home.Run("config", "list"),
                home.Run("config", "doctor"),
            };

            Assert.Equal([1, 1, 0, 0, 0], runs.Select(static r => r.Exit));
            Assert.All(runs, static r => Assert.DoesNotMatch("(?i)denied|permission|EACCES", r.Stderr));
        }
        finally
        {
            File.SetUnixFileMode(folder, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
            File.SetUnixFileMode(home.ConfigFile, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }
        Assert.Equal(original, File.ReadAllText(home.ConfigFile));
    }
}
