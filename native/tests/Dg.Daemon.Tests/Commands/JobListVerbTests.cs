using System.Collections.Immutable;
using System.Text.Json;
using System.Diagnostics;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Daemon.Commands;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Commands;

public sealed class JobListVerbTests
{
    private sealed class RenamedStore : IJobStore
    {
        public StoredJob? JobByLabel(string label) => null;

        public ImmutableArray<StoredJob> UnmovedJobs() =>
            [new StoredJob("id-1", "fresh", "/", true, "2026-12-14T08:15:00.000Z") { IntervalMs = 900_000, RenamedFrom = "old" }];

        public bool DeleteJob(string id) => false;

        public void Dispose() { }
    }

    private static Task<(LifecycleRig Rig, int Exit)> RunAsync(params string[] extra) =>
        RunWithConfigAsync("""{"jobsVersion":2,"jobs":{}}""", extra);

    private static async Task<(LifecycleRig Rig, int Exit)> RunWithConfigAsync(string config, params string[] extra)
    {
        var rig = new LifecycleRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllText(rig.Paths.DaemonConfigPath, config);
        var host = new JobHost
        {
            Lifecycle = rig.Host,
            Loopback = new LoopbackHttp(),
            OpenStore = () => new RenamedStore(),
            StoreAvailable = () => true,
            IsTerminal = () => false,
            ReadLine = (_, _) => ValueTask.FromResult<string?>(null),
            OnInterrupt = _ => new MemoryStream(),
            Delay = (_, _) => Task.CompletedTask,
            Zone = TimeZoneInfo.Utc,
        };
        var exit = await rig.RunWithAsync(handlers => JobVerbs.Register(handlers, () => host), ["job", "list", .. extra]);
        return (rig, exit);
    }

    [Fact]
    public async Task List_RenamedScheduledRow_PrintsWasAndTheOldNameAfterTheName()
    {
        var (rig, exit) = await RunAsync();
        using var _ = rig;

        var line = rig.Stdout.Split('\n').Single(entry => entry.StartsWith("fresh", StringComparison.Ordinal));
        Assert.Equal(0, exit);
        Assert.True(line.IndexOf("was \"old\"", StringComparison.Ordinal) >= "fresh".Length);
    }

    [Fact]
    public async Task List_LineBreakInAScheduledRow_KeepsTheRowOnOneLine()
    {
        var (rig, exit) = await RunWithConfigAsync(
            """{"jobsVersion":2,"jobs":{"bad\nforged":{"argv":["a"],"cwd":"/","schedule":"0 9 * * *\nforged  enabled"}}}""");
        using var _ = rig;

        var rows = rig.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).Where(entry => entry.Contains("forged", StringComparison.Ordinal)).ToList();
        Assert.Equal(0, exit);
        var row = Assert.Single(rows);
        Assert.StartsWith("bad\\u{a}forged", row, StringComparison.Ordinal);
        Assert.Contains("0 9 * * *\\u{a}forged  enabled", row, StringComparison.Ordinal);
    }

    [Fact]
    public async Task List_LineBreakInAContinuousRow_KeepsTheRowOnOneLine()
    {
        var (rig, exit) = await RunWithConfigAsync(
            """{"jobsVersion":2,"jobs":{"bad\r\nforged":{"continuous":true,"argv":["a"],"cwd":"/"}}}""");
        using var _ = rig;

        var rows = rig.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).Where(entry => entry.Contains("forged", StringComparison.Ordinal)).ToList();
        Assert.Equal(0, exit);
        var row = Assert.Single(rows);
        Assert.StartsWith("bad\\u{d}\\u{a}forged", row, StringComparison.Ordinal);
    }

    [Fact]
    public async Task List_RenamedScheduledRowAsJson_KeepsTheRenamedFromKey()
    {
        var (rig, exit) = await RunAsync("--json");
        using var _ = rig;

        Assert.Equal(0, exit);
        Assert.Equal("old", JsonDocument.Parse(rig.Stdout).RootElement.GetProperty("jobs")[0].GetProperty("renamedFrom").GetString());
    }

    private const string DeclaringPackage = """{"dg":{"jobs":{"j":{"continuous":true,"argv":["a"]}}}}""";

    private static readonly TimeSpan HangLimit = TimeSpan.FromSeconds(5);

    private static string DeclarationHashOf(string package) =>
        JobDeclarations.DeclarationHash(JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(package)).TryGetProperty("dg", out var dg) ? dg! : throw new InvalidOperationException());

    private static LifecycleRig SourcedRig(string source)
    {
        var rig = new LifecycleRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllText(rig.Paths.DaemonConfigPath, """{"jobsVersion":2,"jobs":{"x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/"}}}""");
        Directory.CreateDirectory(rig.Paths.JobsDir);
        var record = new System.Text.Json.Nodes.JsonObject
        {
            ["src"] = new System.Text.Json.Nodes.JsonObject
            {
                ["kind"] = "path",
                ["path"] = source,
                ["jobs"] = new System.Text.Json.Nodes.JsonArray("x"),
                ["credentials"] = new System.Text.Json.Nodes.JsonObject(),
                ["declarationHash"] = DeclarationHashOf(DeclaringPackage),
            },
        };
        File.WriteAllText(rig.Paths.JobSourcesPath, record.ToJsonString() + "\n");
        return rig;
    }

    private static async Task<(int Exit, string Stdout)> RunBoundedAsync(LifecycleRig rig, params string[] argv)
    {
        var host = new JobHost
        {
            Lifecycle = rig.Host,
            Loopback = new LoopbackHttp(),
            OpenStore = () => new RenamedStore(),
            StoreAvailable = () => true,
            IsTerminal = () => false,
            ReadLine = (_, _) => ValueTask.FromResult<string?>(null),
            OnInterrupt = _ => new MemoryStream(),
            Delay = (_, _) => Task.CompletedTask,
            Zone = TimeZoneInfo.Utc,
        };
        var exit = await Task.Run(() => rig.RunWithAsync(handlers => JobVerbs.Register(handlers, () => host), argv)).WaitAsync(HangLimit, TestContext.Current.CancellationToken);
        return (exit, rig.Stdout);
    }

    private static bool MakeFifo(string path)
    {
        try
        {
            using var made = Process.Start(new ProcessStartInfo("mkfifo", path) { RedirectStandardError = true, UseShellExecute = false });
            if (made is null)
                return false;
            made.WaitForExit();
            return made.ExitCode == 0;
        }
        catch (System.ComponentModel.Win32Exception)
        {
            return false;
        }
    }

    private static string PackageAsFifo(LifecycleRig rig)
    {
        if (OperatingSystem.IsWindows())
            Assert.Skip("mkfifo is POSIX");
        var dir = Path.Combine(rig.Root, "fifo-source");
        Directory.CreateDirectory(dir);
        if (!MakeFifo(Path.Combine(dir, "package.json")))
            Assert.Skip("mkfifo is not available");
        return dir;
    }

    [Theory]
    [InlineData("list")]
    [InlineData("status")]
    public async Task Verb_SourcePackageJsonIsAFifo_CompletesAndReportsTheSourceAsInvalid(string verb)
    {
        using var rig = new LifecycleRig();
        var dir = PackageAsFifo(rig);
        using var seeded = SourcedRig(dir);
        var (exit, stdout) = await RunBoundedAsync(seeded, "job", verb, "--json");

        Assert.Equal(0, exit);
        Assert.Contains("\"sourceState\":\"invalid\"", stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task List_SourcePackageJsonIsADirectory_ReportsTheSourceAsInvalid()
    {
        using var rig = new LifecycleRig();
        var dir = Path.Combine(rig.Root, "dir-source");
        Directory.CreateDirectory(Path.Combine(dir, "package.json"));
        using var seeded = SourcedRig(dir);

        var (exit, stdout) = await RunBoundedAsync(seeded, "job", "list", "--json");

        Assert.Equal(0, exit);
        Assert.Contains("\"sourceState\":\"invalid\"", stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task List_SourcePackageJsonIsASymlinkToARegularFile_ReportsTheSourceAsOk()
    {
        if (OperatingSystem.IsWindows())
            Assert.Skip("symlinks need privileges on Windows");
        using var rig = new LifecycleRig();
        var dir = Path.Combine(rig.Root, "link-source");
        Directory.CreateDirectory(dir);
        var real = Path.Combine(rig.Root, "real-package.json");
        File.WriteAllText(real, DeclaringPackage);
        File.CreateSymbolicLink(Path.Combine(dir, "package.json"), real);
        using var seeded = SourcedRig(dir);

        var (exit, stdout) = await RunBoundedAsync(seeded, "job", "list", "--json");

        Assert.Equal(0, exit);
        Assert.Contains("\"sourceState\":\"ok\"", stdout, StringComparison.Ordinal);
    }
}
