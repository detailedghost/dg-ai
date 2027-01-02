using Dg.Daemon.Autostart;
using Dg.Daemon.Commands;
using Dg.Daemon.Tests.Commands;

namespace Dg.Daemon.Tests.Autostart;

public sealed class AutostartVerbTests
{
    private const string HandOver = "a daemon is already running outside the service manager; run dg daemon restart to hand it over";
    private const string StopFirst = "hint: run dg daemon stop first; the service manager has a shorter stop limit";

    private static string ProgramOf(LifecycleRig rig) => Path.Combine(rig.Paths.DataDir, "bin", "current", rig.Platform == "win32" ? "dg.exe" : "dg");

    private static AutostartSpec SpecOf(LifecycleRig rig) =>
        new()
        {
            Name = "dg-daemon",
            Argv = [ProgramOf(rig), "daemon", "serve"],
            DgHome = rig.Env["DG_HOME"],
            LogPath = Path.Combine(rig.Paths.LogDir, "dg-daemon-autostart.log"),
            RestartPreventExitStatus = [3, 69, 78],
            GaveUpArgv = [ProgramOf(rig), "daemon", "__crash-notice", "gave-up"],
        };

    private static Dictionary<string, string> XdgOf(LifecycleRig rig) =>
        new[] { "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_STATE_HOME", "XDG_CACHE_HOME" }.ToDictionary(key => key, key => rig.Env[key]!, StringComparer.Ordinal);

    private static string PlistPath(LifecycleRig rig) => Path.Combine(rig.HomeDir, "Library", "LaunchAgents", "com.detailedghost.dg-daemon.plist");

    private static string TaskXmlPath(LifecycleRig rig) => Path.Combine(rig.Paths.DaemonDir, "dg-daemon.task.xml");

    private static void LiveDaemon(LifecycleRig rig, StubDaemon daemon) => rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port));

    [Fact]
    public async Task Install_Systemd_WritesTheUnitAtMode0600ThenReloadsEnablesWithNowAndEnablesLinger()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.Equal("autostart installed (systemd): the dg daemon starts at login\n", rig.Stdout);
        Assert.Equal(
            [["systemctl", "--user", "daemon-reload"], ["systemctl", "--user", "enable", "--now", "dg-daemon.service"], ["loginctl", "enable-linger"]],
            rig.Runner.Ran
        );
        Assert.Equal(AutostartUnits.SystemdText(SpecOf(rig), XdgOf(rig)), File.ReadAllText(rig.SystemdUnitPath));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(rig.SystemdUnitPath));
        Assert.True(Directory.Exists(rig.Paths.LogDir));
    }

    private static void ArrangeUnit(LifecycleRig rig, string unit)
    {
        rig.WriteProgram();
        if (unit != "wsl-task")
            return;
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.Runner.Reply = argv =>
            argv[0] == "systemctl" ? new RunResult(1, "", "no systemd")
            : argv[0] == "wslpath" ? new RunResult(0, "C:\\wsl\\task.xml\n", "")
            : new RunResult(0, "", "");
    }

    private static StubDaemon ArrangeLaunch(LifecycleRig rig)
    {
        var daemon = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 5555, "fresh"));
            return 5555;
        };
        return daemon;
    }

    private static Task<int> InstallAsync(LifecycleRig rig) => rig.DriveAsync(AutostartVerb.InstallVerbAsync(rig.Host, TestContext.Current.CancellationToken).AsTask());

    private static string UnitText(LifecycleRig rig, string unit) =>
        unit switch
        {
            "systemd" => File.ReadAllText(rig.SystemdUnitPath),
            "launchd" => File.ReadAllText(PlistPath(rig)),
            _ => System.Text.Encoding.Unicode.GetString(File.ReadAllBytes(rig.WslTaskXmlPath), 2, (int)new FileInfo(rig.WslTaskXmlPath).Length - 2),
        };

    private static string PlatformOfUnit(string unit) => unit == "launchd" ? "darwin" : "linux";

    [Theory]
    [InlineData("systemd", "rel-home")]
    [InlineData("systemd", "./rel-home/")]
    [InlineData("launchd", "rel-home")]
    [InlineData("launchd", "./rel-home/")]
    [InlineData("wsl-task", "rel-home")]
    [InlineData("wsl-task", "./rel-home/")]
    public async Task Install_RelativeDgHome_PersistsTheAbsolutePath(string unit, string relative)
    {
        using var rig = new LifecycleRig(PlatformOfUnit(unit));
        rig.UseDgHome(relative);
        ArrangeUnit(rig, unit);
        using var daemon = ArrangeLaunch(rig);
        var absolute = Path.Combine(rig.Root, "rel-home");

        var first = await InstallAsync(rig);
        var second = await InstallAsync(rig);
        var status = AutostartVerb.Status(rig.Host, json: false);

        var text = UnitText(rig, unit);
        Assert.Equal((0, 0, 0), (first, second, status));
        Assert.Equal(absolute, rig.Paths.LegacyHome);
        var expected = unit switch
        {
            "systemd" => $"Environment=\"DG_HOME={absolute.Replace("\\", "\\\\", StringComparison.Ordinal)}\"\n",
            "launchd" => $"<key>DG_HOME</key>\n\t\t<string>{absolute}</string>\n",
            _ => $"DG_HOME={absolute}",
        };
        Assert.Contains(expected, text, StringComparison.Ordinal);
        Assert.Single(text.Split("DG_HOME", StringSplitOptions.None)[1..]);
        Assert.DoesNotContain("DG_HOME=rel-home", text, StringComparison.Ordinal);
        Assert.DoesNotContain("DG_HOME=./", text, StringComparison.Ordinal);
        if (unit == "wsl-task")
        {
            Assert.EndsWith("wsl task: installed\n", rig.Stdout, StringComparison.Ordinal);
            return;
        }
        var spec = SpecOf(rig) with { DgHome = absolute };
        var kind = unit == "systemd" ? AutostartKind.Systemd : AutostartKind.Launchd;
        Assert.Equal(kind, LoginUnit.Current(rig.Host, spec));
        Assert.EndsWith($"autostart: installed ({AutostartKinds.Name(kind)})\n", rig.Stdout, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("systemd", null)]
    [InlineData("systemd", "")]
    [InlineData("launchd", null)]
    [InlineData("launchd", "")]
    [InlineData("wsl-task", null)]
    [InlineData("wsl-task", "")]
    public async Task Install_UnsetOrEmptyDgHome_RecordsNoDgHome(string unit, string? value)
    {
        using var rig = new LifecycleRig(PlatformOfUnit(unit));
        ArrangeUnit(rig, unit);
        if (value is null)
            rig.Env.Remove("DG_HOME");
        else
            rig.Env["DG_HOME"] = value;
        using var daemon = ArrangeLaunch(rig);

        var exit = await InstallAsync(rig);

        Assert.Equal(0, exit);
        Assert.DoesNotContain("DG_HOME", UnitText(rig, unit), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Install_Systemd_UnitRunsTheCurrentLinkWithDaemonServeAndDoesNotRestartOnExitThreeOrSeventyEight()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();

        await rig.RunAsync("autostart", "install");

        var text = File.ReadAllText(rig.SystemdUnitPath);
        var program = Path.Combine(rig.Paths.DataDir, "bin", "current", "dg").Replace("\\", "\\\\", StringComparison.Ordinal);
        Assert.Contains($"ExecStart=\"{program}\" \"daemon\" \"serve\"\n", text, StringComparison.Ordinal);
        Assert.Contains("RestartPreventExitStatus=3 69 78\n", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Install_RunTwice_LeavesOneUnitFileAndExitsZeroBothTimes()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();

        var first = await rig.RunAsync("autostart", "install");
        var bytes = File.ReadAllBytes(rig.SystemdUnitPath);
        var second = await rig.RunAsync("autostart", "install");

        Assert.Equal((0, 0), (first, second));
        Assert.Equal(bytes, File.ReadAllBytes(rig.SystemdUnitPath));
        Assert.Single(Directory.GetFiles(Path.GetDirectoryName(rig.SystemdUnitPath)!));
    }

    [Fact]
    public async Task Install_NoCompiledProgram_ExitsOneNamesTheProgramAndWritesNoUnit()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: autostart install: {ProgramOf(rig)} is missing; install dg first\n", rig.Stderr);
        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Install_UnsupportedPlatform_ReportsItBeforeItChecksTheProgramAndWritesNothing()
    {
        using var rig = new LifecycleRig("freebsd");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: autostart install: unsupported platform \"freebsd\"\n", rig.Stderr);
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Install_WindowsWithDgHomeSet_ExitsOneAndWritesNoTaskXml()
    {
        using var rig = new LifecycleRig("win32");
        rig.WriteProgram();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: autostart install: a scheduled task cannot pass DG_HOME; unset DG_HOME, then run the command again\n", rig.Stderr);
        Assert.False(File.Exists(TaskXmlPath(rig)));
    }

    [Fact]
    public async Task Install_FailedSystemctlEnable_ExitsOneNamesTheCommandAndLeavesNoUnitFile()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        rig.Runner.Reply = argv => argv.Contains("enable") ? new RunResult(1, "", "enable boom\nmore") : new RunResult(0, "", "");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: autostart install: systemctl --user enable --now dg-daemon.service failed: enable boom\n", rig.Stderr);
        Assert.False(File.Exists(rig.SystemdUnitPath));
    }

    [Fact]
    public async Task Install_FailedEnableLinger_RemovesTheUnitLikeRemoveDoesAndExitsOne()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        rig.Runner.Reply = argv => argv[0] == "loginctl" ? new RunResult(1, "", "no linger") : new RunResult(0, "", "");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: autostart install: loginctl enable-linger failed: no linger\n", rig.Stderr);
        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.Contains(["systemctl", "--user", "disable", "--now", "dg-daemon.service"], rig.Runner.Ran);
    }

    [Fact]
    public async Task Install_WithALiveDaemonAndNoUnitBefore_PrintsTheHandOverLineAfterTheInstalledLine()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        LiveDaemon(rig, daemon);

        await rig.RunAsync("autostart", "install");

        Assert.Equal($"autostart installed (systemd): the dg daemon starts at login\n{HandOver}\n", rig.Stdout);
    }

    [Fact]
    public async Task Install_WithALiveDaemonAndTheUnitAlreadyInstalled_PrintsNoHandOverLine()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        LiveDaemon(rig, daemon);

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.DoesNotContain(HandOver, rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Install_NoLiveDaemon_PrintsNoHandOverLine()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();

        await rig.RunAsync("autostart", "install");

        Assert.DoesNotContain(HandOver, rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Install_NoSystemdOnPlainLinux_LeavesNoUnitStartsTheDaemonDetachedLastAndSaysSo()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        rig.Runner.Reply = _ => new RunResult(1, "", "System has not been booted with systemd as init system\nmore");
        using var daemon = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 5555, "fresh"));
            return 5555;
        };

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.Equal(
            "autostart unavailable: no systemd (System has not been booted with systemd as init system); the dg daemon now runs for this session only\n",
            rig.Stdout
        );
        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.Single(rig.Launched);
        Assert.DoesNotContain(rig.Runner.Ran, argv => argv[0] == "schtasks.exe");
    }

    [Fact]
    public async Task Install_NoSystemdOnWsl_RegistersTheWindowsLogonTaskFromTheXmlAndStartsTheDaemonLast()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.WriteProgram();
        rig.Runner.Reply = argv =>
            argv[0] == "systemctl" ? new RunResult(1, "", "no systemd")
            : argv[0] == "wslpath" ? new RunResult(0, "C:\\wsl\\dg-daemon.task.xml\n", "")
            : new RunResult(0, "", "");
        using var daemon = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 5555, "fresh"));
            return 5555;
        };

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.Equal("autostart installed (wsl task): no systemd (no systemd); the dg daemon starts at Windows login and now runs\n", rig.Stdout);
        Assert.Contains(["wslpath", "-w", rig.WslTaskXmlPath], rig.Runner.Ran);
        Assert.Contains(["schtasks.exe", "/Create", "/TN", "dg-daemon-wsl-Ubuntu", "/XML", "C:\\wsl\\dg-daemon.task.xml", "/F"], rig.Runner.Ran);
        var xml = File.ReadAllBytes(rig.WslTaskXmlPath);
        Assert.Equal([(byte)0xFF, 0xFE], xml[..2]);
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(rig.WslTaskXmlPath));
        Assert.Single(rig.Launched);
    }

    [Fact]
    public async Task Install_SystemdOnWsl_EnablesLingerThenRegistersTheTaskThatHoldsWslOpenWithSleepInfinity()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.WriteProgram();
        rig.Runner.Reply = argv => argv[0] == "wslpath" ? new RunResult(0, "C:\\wsl\\x.xml\n", "") : new RunResult(0, "", "");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        var names = rig.Runner.Ran.Select(argv => argv[0]).ToArray();
        Assert.True(Array.IndexOf(names, "loginctl") < Array.IndexOf(names, "wslpath"));
        Assert.True(Array.IndexOf(names, "wslpath") < Array.IndexOf(names, "schtasks.exe"));
        var xml = System.Text.Encoding.Unicode.GetString(File.ReadAllBytes(rig.WslTaskXmlPath), 2, (int)new FileInfo(rig.WslTaskXmlPath).Length - 2);
        Assert.Contains("sleep infinity", xml, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Install_WslTaskRegistrationFails_RemovesTheTaskXmlExitsOneAndStartsNothing()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.WriteProgram();
        rig.Runner.Reply = argv =>
            argv[0] == "systemctl" ? new RunResult(1, "", "no systemd")
            : argv[0] == "wslpath" ? new RunResult(0, "C:\\x.xml\n", "")
            : argv[0] == "schtasks.exe" ? new RunResult(1, "", "access denied")
            : new RunResult(0, "", "");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: autostart install: schtasks.exe /Create /TN dg-daemon-wsl-Ubuntu /XML C:\\x.xml /F failed: access denied\n", rig.Stderr);
        Assert.False(File.Exists(rig.WslTaskXmlPath));
        Assert.Empty(rig.Launched);
    }

    [Theory]
    [InlineData("a b")]
    [InlineData("-leading")]
    [InlineData("semi;colon")]
    public async Task Install_WslDistroNameThatFailsThePattern_ExitsOneAndWritesNothing(string distro)
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = distro;
        rig.WriteProgram();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: autostart install: WSL_DISTRO_NAME \"{distro}\" is not valid\n", rig.Stderr);
        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Install_Darwin_WritesThePlistBootsOutAndBootstrapsItAfterCreatingTheLogDirectory()
    {
        using var rig = new LifecycleRig("darwin");
        rig.WriteProgram();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.Equal("autostart installed (launchd): the dg daemon starts at login\n", rig.Stdout);
        Assert.Equal(
            [["launchctl", "bootout", "gui/1000/com.detailedghost.dg-daemon"], ["launchctl", "bootstrap", "gui/1000", PlistPath(rig)]],
            rig.Runner.Ran
        );
        Assert.Equal(AutostartUnits.LaunchdText(SpecOf(rig)), File.ReadAllText(PlistPath(rig)));
        Assert.True(Directory.Exists(rig.Paths.LogDir));
    }

    [Fact]
    public async Task Install_Windows_WritesTheTaskXmlWithTheByteOrderMarkThenEndsCreatesAndRunsTheTask()
    {
        using var rig = new LifecycleRig("win32");
        rig.Env.Remove("DG_HOME");
        rig.WriteProgram();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.Equal("autostart installed (task): the dg daemon starts at login\n", rig.Stdout);
        Assert.Equal(
            [["schtasks", "/End", "/TN", "dg-daemon"], ["schtasks", "/Create", "/TN", "dg-daemon", "/XML", TaskXmlPath(rig), "/F"], ["schtasks", "/Run", "/TN", "dg-daemon"]],
            rig.Runner.Ran
        );
        Assert.Equal([(byte)0xFF, 0xFE], File.ReadAllBytes(TaskXmlPath(rig))[..2]);
    }

    [Theory]
    [InlineData("remove", true, true, false)]
    [InlineData("remove", true, false, true)]
    [InlineData("remove", false, false, true)]
    [InlineData("install", true, true, false)]
    [InlineData("install", true, false, true)]
    public async Task WindowsTaskEnd_DropsTheRunMarkOnlyOfADaemonThatItStopped(string verb, bool alive, bool stops, bool keepsMark)
    {
        using var rig = new LifecycleRig("win32");
        rig.Env.Remove("DG_HOME");
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        var handle = LifecycleRig.HandleOn(1);
        rig.WritePidFile(handle);
        if (alive)
            rig.Control.Alive.Add((int)handle.Pid);
        var mark = Path.Combine(rig.Paths.DaemonDir, RunMark.FileName);
        RunMark.Write(rig.Paths.DaemonDir, (int)handle.Pid);
        bool? markAtRun = null;
        rig.Runner.Reply = argv =>
        {
            if (stops && argv[1] == "/End")
                rig.Control.Alive.Remove((int)handle.Pid);
            if (argv[1] == "/Run")
                markAtRun = File.Exists(mark);
            return new RunResult(0, "", "");
        };

        await rig.RunAsync("autostart", verb);

        Assert.Equal(keepsMark, File.Exists(mark));
        Assert.Equal(verb == "install" ? keepsMark : null, markAtRun);
    }

    [Theory]
    [InlineData("darwin")]
    [InlineData("win32")]
    public async Task Install_UnitAlreadyCurrentAndDaemonLive_RestartsNothing(string platform)
    {
        using var rig = new LifecycleRig(platform);
        if (platform == "win32")
            rig.Env.Remove("DG_HOME");
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        LiveDaemon(rig, daemon);
        rig.Runner.Ran.Clear();

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(0, exit);
        Assert.Empty(rig.Runner.Ran);
        Assert.StartsWith("autostart installed (", rig.Stdout.Split('\n')[^2], StringComparison.Ordinal);
    }

    [Fact]
    public async Task Install_DarwinPlistCurrentButDaemonNotLive_InstallsAgain()
    {
        using var rig = new LifecycleRig("darwin");
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        rig.Runner.Ran.Clear();

        await rig.RunAsync("autostart", "install");

        Assert.Equal(2, rig.Runner.Ran.Count);
    }

    [Fact]
    public async Task Install_DarwinPlistThatDiffers_InstallsAgainAndRewritesIt()
    {
        using var rig = new LifecycleRig("darwin");
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        File.WriteAllText(PlistPath(rig), "stale");
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        LiveDaemon(rig, daemon);
        rig.Runner.Ran.Clear();

        await rig.RunAsync("autostart", "install");

        Assert.Equal(2, rig.Runner.Ran.Count);
        Assert.Equal(AutostartUnits.LaunchdText(SpecOf(rig)), File.ReadAllText(PlistPath(rig)));
    }

    [Fact]
    public async Task Install_UnmanagedWslTask_PassesOnlyTheSetXdgKeysAsEnvArgumentsAndRegistersTheTaskWithTheXmlBytes()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.Env.Remove("XDG_STATE_HOME");
        var cache = Path.Combine(rig.Root, "cache dir");
        rig.Env["XDG_CACHE_HOME"] = cache;
        rig.WriteProgram();
        rig.Runner.Reply = argv =>
            argv[0] == "systemctl" ? new RunResult(1, "", "no systemd")
            : argv[0] == "wslpath" ? new RunResult(0, "C:\\wsl\\task.xml\n", "")
            : new RunResult(0, "", "");
        using var daemon = StubDaemon.Healthy("fresh");
        rig.OnLaunch = _ =>
        {
            rig.WritePidFile(LifecycleRig.HandleOn(daemon.Port, 5555, "fresh"));
            return 5555;
        };

        var exit = await rig.RunAsync("autostart", "install");

        var expected = new AutostartSpec
        {
            Name = "dg-daemon",
            Argv =
            [
                "wsl.exe",
                "-d",
                "Ubuntu",
                "--exec",
                "env",
                $"DG_HOME={rig.Env["DG_HOME"]}",
                $"XDG_CONFIG_HOME={rig.Env["XDG_CONFIG_HOME"]}",
                $"XDG_DATA_HOME={rig.Env["XDG_DATA_HOME"]}",
                $"XDG_CACHE_HOME={cache}",
                ProgramOf(rig),
                "daemon",
                "serve",
            ],
            LogPath = Path.Combine(rig.Paths.LogDir, "dg-daemon-autostart.log"),
        };
        Assert.Equal(0, exit);
        Assert.Equal(AutostartUnits.WindowsTaskXmlBytes(expected), File.ReadAllBytes(rig.WslTaskXmlPath));
        Assert.Contains(["schtasks.exe", "/Create", "/TN", "dg-daemon-wsl-Ubuntu", "/XML", "C:\\wsl\\task.xml", "/F"], rig.Runner.Ran);
        var xml = System.Text.Encoding.Unicode.GetString(File.ReadAllBytes(rig.WslTaskXmlPath), 2, (int)new FileInfo(rig.WslTaskXmlPath).Length - 2);
        Assert.DoesNotContain("XDG_STATE_HOME", xml, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData('\0')]
    [InlineData('\n')]
    [InlineData('\u007f')]
    public async Task Install_UnmanagedWslTaskWithAControlCharacterInAnXdgValue_RefusesBeforeItWritesTheTaskXml(char control)
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.WriteProgram();
        rig.Env["XDG_DATA_HOME"] = Path.Combine(rig.Root, $"x{control}y");
        rig.Runner.Reply = argv => argv[0] == "systemctl" ? new RunResult(1, "", "no systemd") : new RunResult(0, "", "");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal("dg daemon: autostart install: XDG_DATA_HOME holds a control character; fix it and run the command again\n", rig.Stderr);
        Assert.False(File.Exists(rig.WslTaskXmlPath));
        Assert.False(File.Exists(rig.SystemdUnitPath));
        Assert.DoesNotContain(rig.Runner.Ran, argv => argv[0] is "schtasks.exe" or "wslpath");
        Assert.Empty(rig.Launched);
    }

    [Theory]
    [InlineData("no domain\nmore", "no domain")]
    [InlineData("", "launchctl bootstrap failed")]
    public async Task Install_DarwinBootstrapFails_ExitsOneWithTheFirstStderrLineLeavesNoPlistAndStartsNothing(string stderr, string reason)
    {
        using var rig = new LifecycleRig("darwin");
        rig.WriteProgram();
        rig.Runner.Reply = argv => argv[1] == "bootstrap" ? new RunResult(1, "", stderr) : new RunResult(0, "", "");

        var exit = await rig.RunAsync("autostart", "install");

        Assert.Equal(1, exit);
        Assert.Equal($"dg daemon: autostart install: {reason}\n", rig.Stderr);
        Assert.False(File.Exists(PlistPath(rig)));
        Assert.Empty(rig.Launched);
    }

    [Fact]
    public async Task InstallRemoveAndStatus_WithADgPhoneUnitBeside_LeaveItsBytesAndModeAndNameNoDgPhoneArgument()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        var phoneUnit = AutostartFixtures.SeedUnit(Path.Combine(Path.GetDirectoryName(rig.SystemdUnitPath)!, "dg-phone.service"), "phone");
        var bytes = File.ReadAllBytes(phoneUnit);
        var mode = OperatingSystem.IsWindows() ? default : File.GetUnixFileMode(phoneUnit);

        var install = await rig.RunAsync("autostart", "install");
        var status = await rig.RunAsync("autostart", "status");
        var remove = await rig.RunAsync("autostart", "remove");

        Assert.Equal((0, 0, 0), (install, status, remove));
        Assert.Equal(bytes, File.ReadAllBytes(phoneUnit));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(mode, File.GetUnixFileMode(phoneUnit));
        Assert.DoesNotContain(rig.Runner.Ran, argv => argv.Any(word => word.Contains("dg-phone", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task InstallAsync_Result_IsAnAutostartOutcomeRecordNamingTheKind()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();

        var outcome = await AutostartVerb.InstallAsync(rig.Host, TestContext.Current.CancellationToken);

        Assert.Equal(new AutostartOutcome.Installed(AutostartKind.Systemd), outcome);
    }

    [Fact]
    public async Task Remove_NoUnit_PrintsNotInstalled()
    {
        using var rig = new LifecycleRig();

        var exit = await rig.RunAsync("autostart", "remove");

        Assert.Equal(0, exit);
        Assert.Equal("autostart: not installed\n", rig.Stdout);
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Remove_InstalledUnit_DisablesItDeletesTheFileAndReportsNotInstalledOnTheSecondRun()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        rig.Runner.Ran.Clear();

        var first = await rig.RunAsync("autostart", "remove");
        var second = await rig.RunAsync("autostart", "remove");

        Assert.Equal((0, 0), (first, second));
        Assert.Equal("autostart removed\nautostart: not installed\n", rig.Stdout[rig.Stdout.IndexOf("autostart removed", StringComparison.Ordinal)..]);
        Assert.Equal([["systemctl", "--user", "disable", "--now", "dg-daemon.service"]], rig.Runner.Ran);
        Assert.False(File.Exists(rig.SystemdUnitPath));
    }

    [Fact]
    public async Task Remove_WithALiveDaemon_PrintsTheStopFirstHintBeforeItRemovesTheUnit()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        using var daemon = StubDaemon.Healthy(LifecycleRig.Instance);
        LiveDaemon(rig, daemon);

        await rig.RunAsync("autostart", "remove");

        Assert.EndsWith($"{StopFirst}\nautostart removed\n", rig.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Remove_OnWsl_DeletesTheTaskAndItsXmlEvenWhenTheDeleteFails()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllBytes(rig.WslTaskXmlPath, [0xFF, 0xFE]);
        rig.Runner.Reply = argv => argv[0] == "schtasks.exe" ? new RunResult(1, "", "not found") : new RunResult(0, "", "");
        rig.Runner.Ran.Clear();

        var exit = await rig.RunAsync("autostart", "remove");

        Assert.Equal(0, exit);
        Assert.Contains(["schtasks.exe", "/Delete", "/TN", "dg-daemon-wsl-Ubuntu", "/F"], rig.Runner.Ran);
        Assert.False(File.Exists(rig.WslTaskXmlPath));
        Assert.False(File.Exists(rig.SystemdUnitPath));
    }

    [Fact]
    public async Task Remove_OnWslWithOnlyTheTaskXml_StillDeletesTheTaskAndTheXml()
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllBytes(rig.WslTaskXmlPath, [0xFF, 0xFE]);

        var exit = await rig.RunAsync("autostart", "remove");

        Assert.Equal(0, exit);
        Assert.Equal("autostart: not installed\n", rig.Stdout);
        Assert.Equal([["schtasks.exe", "/Delete", "/TN", "dg-daemon-wsl-Ubuntu", "/F"]], rig.Runner.Ran);
        Assert.False(File.Exists(rig.WslTaskXmlPath));
    }

    [Fact]
    public async Task Status_NoUnit_PrintsNotInstalledAndTheJsonNullKindAndRunsNoCommand()
    {
        using var rig = new LifecycleRig();

        await rig.RunAsync("autostart", "status");
        await rig.RunAsync("autostart", "status", "--json");

        Assert.Equal("autostart: not installed\n{\"installed\":false,\"kind\":null}\n", rig.Stdout);
        Assert.Empty(rig.Runner.Ran);
    }

    [Fact]
    public async Task Status_InstalledUnit_PrintsTheKindInTextAndInJson()
    {
        using var rig = new LifecycleRig();
        rig.WriteProgram();
        await rig.RunAsync("autostart", "install");
        var before = rig.Stdout.Length;

        await rig.RunAsync("autostart", "status");
        await rig.RunAsync("autostart", "status", "--json");

        Assert.Equal("autostart: installed (systemd)\n{\"installed\":true,\"kind\":\"systemd\"}\n", rig.Stdout[before..]);
    }

    [Theory]
    [InlineData(false, "autostart: not installed\nwsl task: not installed\n", "{\"installed\":false,\"kind\":null,\"wslTask\":false}\n")]
    [InlineData(true, "autostart: not installed\nwsl task: installed\n", "{\"installed\":false,\"kind\":null,\"wslTask\":true}\n")]
    public async Task Status_OnWsl_AddsTheWslTaskLineAndTheWslTaskJsonKey(bool taskFile, string text, string json)
    {
        using var rig = new LifecycleRig();
        rig.Env["WSL_DISTRO_NAME"] = "Ubuntu";
        if (taskFile)
        {
            Directory.CreateDirectory(rig.Paths.DaemonDir);
            File.WriteAllBytes(rig.WslTaskXmlPath, [0xFF, 0xFE]);
        }

        await rig.RunAsync("autostart", "status");
        await rig.RunAsync("autostart", "status", "--json");

        Assert.Equal(text + json, rig.Stdout);
        Assert.Empty(rig.Runner.Ran);
    }
}
