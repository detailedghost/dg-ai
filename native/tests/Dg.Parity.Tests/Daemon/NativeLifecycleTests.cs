using System.Diagnostics;
using System.Text.Json;
using System.Text.RegularExpressions;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed partial class NativeLifecycleTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell shim");

    private static string RepoVersion() =>
        Regex.Match(File.ReadAllText(Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "package.json")), "\"version\":\\s*\"([^\"]+)\"").Groups[1].Value;

    private static string BunEntry => Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "src", "index.ts");

    private static Dictionary<string, string> EnvOf(NativeHome home, int port, bool native = true, params (string Key, string Value)[] extra)
    {
        var env = home.Env(port).Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value!, StringComparer.Ordinal);
        env["DG_BUILD_VERSION"] = "9.9.9-fixture";
        if (!native)
            env.Remove("DG_DAEMON_NATIVE");
        foreach (var (key, value) in extra)
            env[key] = value;
        return env;
    }

    private static Task<RunResult> NativeAsync(NativeHome home, int port, TimeSpan? timeout, params string[] argv) =>
        Proc.RunAsync(home.Install, ["daemon", .. argv], EnvOf(home, port), Path.GetDirectoryName(home.Install)!, "", true, timeout ?? Limit);

    private static Task<RunResult> BunAsync(NativeHome home, int port, params string[] argv) =>
        Proc.RunAsync(FrontDoorHost.Shared.Bun, [BunEntry, .. argv], EnvOf(home, port, native: false), FrontDoorHost.Shared.RepoRoot, "", true, Limit);

    private static void Stamp(NativeHome home) => home.WriteStamp(RepoVersion(), 16);

    private static JsonElement? PidFile(NativeHome home) =>
        File.Exists(home.Paths.PidPath) ? JsonDocument.Parse(File.ReadAllText(home.Paths.PidPath)).RootElement.Clone() : null;

    private static bool Alive(int pid)
    {
        var stat = $"/proc/{pid}/stat";
        if (!File.Exists(stat))
            return false;
        try
        {
            var text = File.ReadAllText(stat);
            return text[(text.LastIndexOf(')') + 2)..][0] is not ('Z' or 'X');
        }
        catch (IOException)
        {
            return false;
        }
    }

    private static bool GroupAlive(int pgid) =>
        Directory
            .EnumerateDirectories("/proc")
            .Select(path => Path.GetFileName(path))
            .Where(name => int.TryParse(name, out _))
            .Any(name =>
            {
                try
                {
                    var text = File.ReadAllText($"/proc/{name}/stat");
                    var fields = text[(text.LastIndexOf(')') + 2)..].Split(' ');
                    return fields[0] is not ("Z" or "X") && int.Parse(fields[2], System.Globalization.CultureInfo.InvariantCulture) == pgid;
                }
                catch (Exception ex) when (ex is IOException or FormatException)
                {
                    return false;
                }
            });

    private static void KillRecorded(NativeHome home)
    {
        if (PidFile(home) is { } handle && Alive(handle.GetProperty("pid").GetInt32()))
            Process.GetProcessById(handle.GetProperty("pid").GetInt32()).Kill(entireProcessTree: true);
    }

    private static async Task WaitGoneAsync(int pid)
    {
        var deadline = DateTime.UtcNow + Limit;
        while (Alive(pid) && DateTime.UtcNow < deadline)
            await Task.Delay(50, TestContext.Current.CancellationToken);
        Assert.False(Alive(pid), $"pid {pid} still runs");
    }

    [Fact]
    public async Task Verbs_StampedHome_StartStatusRestartAndStopRunNativelyAndManageANativeDaemon()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var port = NativeHome.FreePort();
        try
        {
            var started = await NativeAsync(home, port, TimeSpan.FromSeconds(15), "start", "--json");

            var first = PidFile(home)!.Value.GetProperty("pid").GetInt32();
            Assert.Equal(0, started.Exit);
            Assert.Equal($"{{\"started\":true,\"pid\":{first},\"port\":{port},\"version\":\"{RepoVersion()}\"}}\n", started.Stdout);
            Assert.Equal(Path.GetFullPath(home.Install), File.ResolveLinkTarget($"/proc/{first}/exe", true)!.FullName);

            var status = await NativeAsync(home, port, null, "status");
            Assert.Equal(0, status.Exit);
            Assert.Equal("dg-daemon", JsonDocument.Parse(status.Stdout).RootElement.GetProperty("daemon").GetString());
            Assert.StartsWith("{\n  \"", status.Stdout, StringComparison.Ordinal);

            var restarted = await NativeAsync(home, port, null, "restart");
            var second = PidFile(home)!.Value.GetProperty("pid").GetInt32();
            Assert.Equal(0, restarted.Exit);
            Assert.NotEqual(first, second);
            Assert.Equal($"dg daemon stopped (pid {first})\ndg daemon started on 127.0.0.1:{port} (pid {second}, version {RepoVersion()})\n", restarted.Stdout);
            await WaitGoneAsync(first);

            var stopped = await NativeAsync(home, port, null, "stop");
            Assert.Equal(0, stopped.Exit);
            Assert.Equal($"dg daemon stopped (pid {second})\n", stopped.Stdout);
            Assert.False(File.Exists(home.Paths.PidPath));
            await WaitGoneAsync(second);
            Assert.All(home.ShimCalls, call => Assert.Equal("daemon __prestart", call));
        }
        finally
        {
            KillRecorded(home);
        }
    }

    [Fact]
    public async Task Start_LiveNativeDaemon_PrintsTheAlreadyRunningLineWithItsPidAndVersion()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var port = NativeHome.FreePort();
        var daemon = home.Start(port);
        var pid = (await daemon.WaitForPidFileAsync(home.Paths.PidPath)).GetProperty("pid").GetInt32();

        var run = await NativeAsync(home, port, null, "start");

        Assert.Equal(0, run.Exit);
        Assert.Equal($"dg daemon already running on 127.0.0.1:{port} (pid {pid}, version {RepoVersion()})\n", run.Stdout);
    }

    [Fact]
    public async Task Start_NoDaemon_ReturnsInsideFifteenSecondsWithTheStdoutPipeAtEndOfFileWhileTheDaemonRuns()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var port = NativeHome.FreePort();
        try
        {
            var run = await NativeAsync(home, port, TimeSpan.FromSeconds(15), "start");

            Assert.Equal(0, run.Exit);
            var pid = PidFile(home)!.Value.GetProperty("pid").GetInt32();
            Assert.True(Alive(pid));
        }
        finally
        {
            KillRecorded(home);
        }
    }

    [Fact]
    public async Task Stop_ForceOfADaemonWithASigtermProofService_LeavesNoServiceProcessTreeAlive()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var config = new System.Text.Json.Nodes.JsonObject
        {
            ["jobsVersion"] = 2,
            ["jobs"] = new System.Text.Json.Nodes.JsonObject
            {
                ["stubborn"] = new System.Text.Json.Nodes.JsonObject
                {
                    ["continuous"] = true,
                    ["argv"] = new System.Text.Json.Nodes.JsonArray("/bin/sh", "-c", "trap '' TERM; while :; do sleep 1; done"),
                    ["cwd"] = home.Root,
                    ["enabled"] = true,
                },
            },
        };
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.DaemonConfigPath)!);
        File.WriteAllText(home.Paths.DaemonConfigPath, config.ToJsonString());
        var port = NativeHome.FreePort();
        var daemon = home.Start(port);
        var daemonPid = (await daemon.WaitForPidFileAsync(home.Paths.PidPath)).GetProperty("pid").GetInt32();
        var servicePidFile = Path.Combine(home.Paths.DaemonDir, "services", "stubborn.pid");
        var deadline = DateTime.UtcNow + Limit;
        while (!File.Exists(servicePidFile) && DateTime.UtcNow < deadline)
            await Task.Delay(50, TestContext.Current.CancellationToken);
        var servicePid = int.Parse(File.ReadAllText(servicePidFile).Trim(), System.Globalization.CultureInfo.InvariantCulture);
        Assert.True(GroupAlive(servicePid));

        var run = await NativeAsync(home, port, null, "stop", "--force");

        Assert.Equal(0, run.Exit);
        Assert.Equal($"dg daemon stopped (pid {daemonPid}, forced)\n", run.Stdout);
        await WaitGoneAsync(daemonPid);
        await WaitGoneAsync(servicePid);
        Assert.False(GroupAlive(servicePid));
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    public static TheoryData<bool, bool, bool> InteropCases() =>
        new()
        {
            { true, false, false },
            { false, true, false },
            { true, false, true },
            { false, true, true },
        };

    [Theory]
    [MemberData(nameof(InteropCases))]
    public async Task Stop_DaemonOfTheOtherRuntime_EndsItWhetherItAnswersOrIsFrozenWithForce(bool nativeDaemon, bool nativeStopper, bool frozen)
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var port = NativeHome.FreePort();
        int pid;
        Process? bunDaemon = null;
        try
        {
            if (nativeDaemon)
            {
                var daemon = home.Start(port);
                pid = (await daemon.WaitForPidFileAsync(home.Paths.PidPath)).GetProperty("pid").GetInt32();
            }
            else
            {
                var info = new ProcessStartInfo(FrontDoorHost.Shared.Bun) { UseShellExecute = false, WorkingDirectory = FrontDoorHost.Shared.RepoRoot };
                info.ArgumentList.Add(BunEntry);
                info.ArgumentList.Add("serve");
                info.Environment.Clear();
                foreach (var (key, value) in EnvOf(home, port, native: false))
                    info.Environment[key] = value;
                bunDaemon = Process.Start(info)!;
                var deadline = DateTime.UtcNow + Limit;
                while (PidFile(home) is null && DateTime.UtcNow < deadline)
                    await Task.Delay(50, TestContext.Current.CancellationToken);
                pid = PidFile(home)!.Value.GetProperty("pid").GetInt32();
            }
            if (frozen)
                Process.Start("kill", ["-STOP", pid.ToString(System.Globalization.CultureInfo.InvariantCulture)])!.WaitForExit();
            string[] argv = frozen ? ["stop", "--force"] : ["stop"];

            var run = nativeStopper ? await NativeAsync(home, port, null, argv) : await BunAsync(home, port, argv);

            await WaitGoneAsync(pid);
            Assert.False(File.Exists(home.Paths.PidPath));
            if (frozen)
            {
                Assert.Equal(1, run.Exit);
                Assert.Equal("dg daemon: could not list the jobs (the daemon does not answer); a job process can still run\n", run.Stderr);
            }
            else
            {
                Assert.Equal(0, run.Exit);
                Assert.Equal($"dg daemon stopped (pid {pid})\n", run.Stdout);
            }
        }
        finally
        {
            KillRecorded(home);
            bunDaemon?.Dispose();
        }
    }

    [Fact]
    public async Task Restart_LiveBunDaemon_StopsItAndStartsANativeDaemonInTheSameHome()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var port = NativeHome.FreePort();
        var info = new ProcessStartInfo(FrontDoorHost.Shared.Bun) { UseShellExecute = false, WorkingDirectory = FrontDoorHost.Shared.RepoRoot };
        info.ArgumentList.Add(BunEntry);
        info.ArgumentList.Add("serve");
        info.Environment.Clear();
        foreach (var (key, value) in EnvOf(home, port, native: false))
            info.Environment[key] = value;
        using var bunDaemon = Process.Start(info)!;
        try
        {
            var deadline = DateTime.UtcNow + Limit;
            while (PidFile(home) is null && DateTime.UtcNow < deadline)
                await Task.Delay(50, TestContext.Current.CancellationToken);
            var bunPid = PidFile(home)!.Value.GetProperty("pid").GetInt32();

            var run = await NativeAsync(home, port, null, "restart");

            Assert.Equal(0, run.Exit);
            var nativePid = PidFile(home)!.Value.GetProperty("pid").GetInt32();
            Assert.NotEqual(bunPid, nativePid);
            Assert.Equal(Path.GetFullPath(home.Install), File.ResolveLinkTarget($"/proc/{nativePid}/exe", true)!.FullName);
            await WaitGoneAsync(bunPid);
        }
        finally
        {
            KillRecorded(home);
        }
    }

    [Fact]
    public async Task Start_WslNatNetworking_ExitsThreeWithTheBunTextAndStartsNothing()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var port = NativeHome.FreePort();
        var env = EnvOf(home, port, true, ("WSL_DISTRO_NAME", "Ubuntu"), ("DG_WSL_NETWORKING_MODE", "nat"));

        var run = await Proc.RunAsync(home.Install, ["daemon", "start"], env, Path.GetDirectoryName(home.Install)!, "", true, Limit);

        Assert.Equal(3, run.Exit);
        Assert.StartsWith("dg daemon: dg daemon refuses to start on WSL in NAT networking mode: ", run.Stderr, StringComparison.Ordinal);
        Assert.Equal("", run.Stdout);
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    public static TheoryData<string[], int, bool> BlockedVerbs() =>
        new()
        {
            { new[] { "status" }, 0, false },
            { new[] { "start" }, 78, true },
            { new[] { "restart" }, 78, true },
            { new[] { "autostart", "install" }, 78, true },
            { new[] { "autostart", "remove" }, 0, true },
            { new[] { "autostart", "status" }, 0, false },
        };

    [Theory]
    [MemberData(nameof(BlockedVerbs))]
    public async Task Verb_StampedHomeWithALegacyFolderBesideItsTarget_GivesTheBunResultThroughDgCore(string[] argv, int exit, bool blockText)
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var legacy = Path.Combine(home.Paths.LegacyHome, "daemon");
        foreach (var folder in new[] { legacy, home.Paths.DaemonDir })
        {
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "key"), "k");
        }

        var run = await NativeAsync(home, NativeHome.FreePort(), null, argv);

        Assert.Equal(exit, run.Exit);
        Assert.Equal(blockText, (run.Stderr + run.Stdout).Contains("two daemon folders hold data", StringComparison.Ordinal));
        Assert.Single(home.ShimCalls);
        Assert.False(File.Exists(home.Paths.PidPath));
    }

    public static TheoryData<string> Shells() => new() { "bash", "zsh", "fish" };

    [Theory]
    [MemberData(nameof(Shells))]
    public async Task Completion_Shell_PrintsTheBytesOfTheBunOutputAndStartsNoDgCore(string shell)
    {
        Linux();
        using var home = new NativeHome();
        var port = NativeHome.FreePort();

        var native = await NativeAsync(home, port, null, "completion", shell);
        var bun = await BunAsync(home, port, "completion", shell);

        Assert.Equal(0, native.Exit);
        Assert.Equal(bun.StdoutBytes, native.StdoutBytes);
        Assert.Equal(bun.StderrBytes, native.StderrBytes);
        Assert.Empty(home.ShimCalls);
    }

    [Fact]
    public async Task Completion_BlockedLayout_StillPrintsNativelyWithNoDgCore()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        var legacy = Path.Combine(home.Paths.LegacyHome, "daemon");
        foreach (var folder in new[] { legacy, home.Paths.DaemonDir })
        {
            Directory.CreateDirectory(folder);
            File.WriteAllText(Path.Combine(folder, "key"), "k");
        }

        var run = await NativeAsync(home, NativeHome.FreePort(), null, "completion", "bash");

        Assert.Equal(0, run.Exit);
        Assert.NotEmpty(run.StdoutBytes);
        Assert.Empty(home.ShimCalls);
    }

    [Fact]
    public async Task Completion_UnknownShell_GivesTheCommanderChoicesErrorWithExitOneAndStartsNoDgCore()
    {
        Linux();
        using var home = new NativeHome();

        var run = await NativeAsync(home, NativeHome.FreePort(), null, "completion", "nope");

        Assert.Equal(1, run.Exit);
        Assert.StartsWith("error: command-argument value 'nope' is invalid for argument 'shell'. Allowed choices are bash, zsh, fish.\n\nUsage: dg daemon completion [options] <shell>\n", run.Stderr, StringComparison.Ordinal);
        Assert.Empty(home.ShimCalls);
    }
}
