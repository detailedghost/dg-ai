using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Parity.Tests.Harness;

namespace Dg.Parity.Tests.Daemon;

internal sealed record JobCase(string Name, string[] Argv, Action<NativeHome> Seed);

internal static partial class JobVerbRig
{
    public static readonly TimeSpan Limit = TimeSpan.FromSeconds(60);

    public const string Root = "$ROOT";

    public static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell shim");

    public static void AssertNoJobShim(NativeHome home) =>
        Assert.DoesNotContain(home.ShimCalls, call => call.StartsWith("job", StringComparison.Ordinal));

    public static string RepoVersion() =>
        VersionPattern().Match(File.ReadAllText(Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "package.json"))).Groups[1].Value;

    public static string BunEntry => Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "src", "index.ts");

    public static Dictionary<string, string> EnvOf(NativeHome home, int port, bool native, params (string Key, string Value)[] extra)
    {
        var env = home.Env(port).Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value!, StringComparer.Ordinal);
        env["DG_BUILD_VERSION"] = "9.9.9-fixture";
        env["DG_KEY_SOURCE"] = "file";
        if (!native)
            env.Remove("DG_DAEMON_NATIVE");
        foreach (var (key, value) in extra)
            env[key] = value;
        return env;
    }

    public static string[] Expand(IEnumerable<string> argv, NativeHome home) =>
        [.. argv.Select(arg => arg.Replace(Root, home.Root, StringComparison.Ordinal))];

    public static Task<RunResult> NativeAsync(NativeHome home, int port, IEnumerable<string> argv, TimeSpan? timeout = null) =>
        Proc.RunAsync(home.Install, Expand(argv, home), EnvOf(home, port, native: true), Path.GetDirectoryName(home.Install)!, "", true, timeout ?? Limit);

    public static Task<RunResult> BunAsync(NativeHome home, int port, IEnumerable<string> argv, TimeSpan? timeout = null) =>
        Proc.RunAsync(FrontDoorHost.Shared.Bun, [BunEntry, .. Expand(argv, home)], EnvOf(home, port, native: false), FrontDoorHost.Shared.RepoRoot, "", true, timeout ?? Limit);

    public static void Stamp(NativeHome home) => home.WriteStamp(RepoVersion(), 16);

    public static string Normalize(string text, NativeHome home, int port) =>
        text.Replace(home.Root, Root, StringComparison.Ordinal).Replace(port.ToString(System.Globalization.CultureInfo.InvariantCulture), "$PORT", StringComparison.Ordinal);

    public static string ConfigText(NativeHome home) => File.Exists(home.Paths.DaemonConfigPath) ? File.ReadAllText(home.Paths.DaemonConfigPath) : "<absent>";

    public static string LogFile(NativeHome home, string name) => Path.Combine(home.Paths.LogDir, $"service-{name}.log");

    public static JsonObject Sleeper(NativeHome home, bool enabled = false)
    {
        var entry = new JsonObject
        {
            ["continuous"] = true,
            ["argv"] = new JsonArray("/bin/sleep", "600"),
            ["cwd"] = home.Root,
        };
        if (enabled)
            entry["enabled"] = true;
        return entry;
    }

    public static void SeedConfig(NativeHome home, Func<NativeHome, JsonObject>? jobs = null, bool mark = true)
    {
        var config = new JsonObject { ["pinnedOrigin"] = "p" };
        if (mark)
            config["jobsVersion"] = 2;
        config["jobs"] = jobs?.Invoke(home) ?? new JsonObject();
        Directory.CreateDirectory(home.Paths.DaemonDir);
        File.WriteAllText(home.Paths.DaemonConfigPath, config.ToJsonString());
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(home.Paths.DaemonDir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    public static void WriteLog(NativeHome home, string name, string text)
    {
        Directory.CreateDirectory(home.Paths.LogDir);
        File.WriteAllText(LogFile(home, name), text);
    }

    public static void KillRecorded(NativeHome home)
    {
        if (!File.Exists(home.Paths.PidPath))
            return;
        var pid = System.Text.Json.JsonDocument.Parse(File.ReadAllText(home.Paths.PidPath)).RootElement.GetProperty("pid").GetInt32();
        try
        {
            System.Diagnostics.Process.GetProcessById(pid).Kill(entireProcessTree: true);
        }
        catch (ArgumentException) { }
    }

    public static async Task WaitUntilAsync(Func<bool> check, string what)
    {
        var deadline = DateTime.UtcNow + Limit;
        while (!check())
        {
            if (DateTime.UtcNow > deadline)
                throw new TimeoutException(what);
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
    }

    [GeneratedRegex("\"version\":\\s*\"([^\"]+)\"")]
    private static partial Regex VersionPattern();
}
