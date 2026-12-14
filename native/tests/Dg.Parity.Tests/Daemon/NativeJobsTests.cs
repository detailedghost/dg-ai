using System.Globalization;
using System.Text.Json.Nodes;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeJobsTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell");

    private static void WriteConfig(NativeHome home, string label, string[] argv, long? stopTimeoutMs = null)
    {
        var entry = new JsonObject
        {
            ["continuous"] = true,
            ["argv"] = new JsonArray([.. argv.Select(item => (JsonNode?)JsonValue.Create(item))]),
            ["cwd"] = home.Root,
            ["enabled"] = true,
        };
        if (stopTimeoutMs is { } stop)
            entry["stopTimeoutMs"] = stop;
        var config = new JsonObject { ["jobsVersion"] = 2, ["jobs"] = new JsonObject { [label] = entry } };
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.DaemonConfigPath)!);
        File.WriteAllText(home.Paths.DaemonConfigPath, config.ToJsonString());
    }

    private static async Task<int> ServicePidAsync(NativeHome home, string label, int? not = null)
    {
        var file = Path.Combine(home.Paths.DaemonDir, "services", $"{label}.pid");
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            if (File.Exists(file) && int.TryParse(File.ReadAllText(file).Trim(), CultureInfo.InvariantCulture, out var pid) && pid > 1 && pid != not)
                return pid;
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException($"no pid file for {label}");
    }

    private static bool Alive(int pid)
    {
        var stat = $"/proc/{pid}/stat";
        if (!File.Exists(stat))
            return false;
        var text = File.ReadAllText(stat);
        return text[(text.LastIndexOf(')') + 2)..][0] is not ('Z' or 'X');
    }

    [Fact]
    public async Task Serve_AutostartsAnEnabledServiceAndSigtermStopsItBeforeTheDaemonExits()
    {
        Linux();
        using var home = new NativeHome();
        WriteConfig(home, "svc", ["/bin/sleep", "300"]);
        var daemon = home.Start(NativeHome.FreePort());
        await daemon.WaitForPidFileAsync(home.Paths.PidPath);
        var pid = await ServicePidAsync(home, "svc");
        Assert.Equal(Path.GetFullPath(daemon.Install), daemon.ExePath());

        var exit = await daemon.StopAsync();

        Assert.Equal(0, exit);
        Assert.False(Alive(pid));
        Assert.False(File.Exists(Path.Combine(home.Paths.DaemonDir, "services", "svc.pid")));
    }

    [Fact]
    public async Task Serve_ServiceThatIgnoresSigterm_IsKilledAfterItsStopGraceAndTheDaemonStillExitsZero()
    {
        Linux();
        using var home = new NativeHome();
        WriteConfig(home, "stubborn", ["/bin/sh", "-c", "trap '' TERM; while :; do sleep 1; done"], stopTimeoutMs: 500);
        var daemon = home.Start(NativeHome.FreePort());
        await daemon.WaitForPidFileAsync(home.Paths.PidPath);
        var pid = await ServicePidAsync(home, "stubborn");

        var exit = await daemon.StopAsync();

        Assert.Equal(0, exit);
        Assert.False(Alive(pid));
    }

    [Fact]
    public async Task Serve_StalePidFileOfAServiceWhoseProcessIsGone_IsReplacedAndTheServiceRuns()
    {
        Linux();
        using var home = new NativeHome();
        WriteConfig(home, "svc", ["/bin/sleep", "300"]);
        var stale = Path.Combine(home.Paths.DaemonDir, "services", "svc.pid");
        Directory.CreateDirectory(Path.GetDirectoryName(stale)!);
        File.WriteAllText(stale, "999999");
        var daemon = home.Start(NativeHome.FreePort());
        await daemon.WaitForPidFileAsync(home.Paths.PidPath);

        var pid = await ServicePidAsync(home, "svc", not: 999999);

        Assert.NotEqual(999999, pid);
        Assert.True(Alive(pid));
        await daemon.StopAsync();
    }
}
