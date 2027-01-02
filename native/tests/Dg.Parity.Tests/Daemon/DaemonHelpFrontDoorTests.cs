using System.Text.Json;
using Dg.Cli;
using Dg.Core.Abstractions;
using Dg.Core.Paths;
using Dg.Parity.Tests.Harness;
using Dg.Routing;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class DaemonHelpFrontDoorTests
{
    private const int SampleStride = 8;
    private const string FixtureVersion = "9.9.9-fixture";

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell shim");

    private static async Task<RunResult> RunAsync(NativeHome home, bool native, params string[] argv)
    {
        var env = home.Env(0).Where(pair => pair.Value is not null).ToDictionary(pair => pair.Key, pair => pair.Value!, StringComparer.Ordinal);
        env["DG_PARITY_BUN"] = "/bin/true";
        env["DG_BUILD_VERSION"] = FixtureVersion;
        if (native)
            env["DG_DAEMON_NATIVE"] = "1";
        else
            env["DG_DAEMON_NATIVE"] = "0";
        return await Proc.RunAsync(home.Install, argv, env, Path.GetDirectoryName(home.Install)!, "", true, TimeSpan.FromSeconds(60));
    }

    private static string FixtureFolder => Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "common", "fixtures", "daemon", "help");

    private sealed record Fixture(string Name, string[] Argv, string Stdout, string Stderr, int Exit);

    private static Fixture[] DefaultWidthFixtures() =>
        Directory.Exists(FixtureFolder)
            ? [
                .. Directory
                    .EnumerateFiles(FixtureFolder, "*.json")
                    .Where(file => Path.GetFileName(file) is not ("manifest.json" or "parse.json"))
                    .Order(StringComparer.Ordinal)
                    .SelectMany(file => JsonDocument.Parse(File.ReadAllBytes(file)).RootElement.GetProperty("cases").EnumerateArray().ToArray())
                    .Where(item => Unset(item, "stdoutColumns") && Unset(item, "stderrColumns"))
                    .Select(item => new Fixture(
                        item.GetProperty("name").GetString()!,
                        [.. item.GetProperty("argv").EnumerateArray().Select(value => value.GetString()!)],
                        item.GetProperty("stdout").GetString()!,
                        item.GetProperty("stderr").GetString()!,
                        item.GetProperty("exit").GetInt32()
                    )),
            ]
            : [];

    private static bool Unset(JsonElement item, string name) => !item.TryGetProperty(name, out var value) || value.ValueKind != JsonValueKind.Number;

    public static TheoryData<string> SampledNames()
    {
        var data = new TheoryData<string>();
        var all = DefaultWidthFixtures();
        for (var index = 0; index < all.Length; index += SampleStride)
            data.Add(all[index].Name);
        if (data.Count == 0)
            data.Add("no default-width help fixture on disk");
        return data;
    }

    [Theory]
    [MemberData(nameof(SampledNames))]
    public async Task Run_SampledFixtureArgv_GivesTheBunBytesFromTheNativeBinaryAndStartsNoCore(string name)
    {
        Linux();
        var item = DefaultWidthFixtures().Single(candidate => candidate.Name == name);
        using var home = new NativeHome();

        var run = await RunAsync(home, native: true, ["daemon", .. item.Argv]);

        Assert.Equal(item.Stdout, run.Stdout);
        Assert.Equal(item.Stderr, run.Stderr);
        Assert.Equal(item.Exit, run.Exit);
        Assert.Empty(home.ShimCalls);
    }

    [Fact]
    public async Task Run_JobLogsHelp_StartsWithTheUsageLineOnStdoutAndExitsZero()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", "job", "logs", "--help");

        Assert.StartsWith("Usage: dg daemon job logs [options] <name>", run.Stdout);
        Assert.Equal("", run.Stderr);
        Assert.Equal(0, run.Exit);
    }

    [Fact]
    public async Task Run_JobLogsUnknownOption_WritesErrorBlankLineAndHelpToStderrAndExitsOne()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", "job", "logs", "--bogus");

        Assert.StartsWith("error: unknown option '--bogus'\n\nUsage: dg daemon job logs [options] <name>\n", run.Stderr);
        Assert.Equal("", run.Stdout);
        Assert.Equal(1, run.Exit);
    }

    [Fact]
    public async Task Run_MisspelledJobVerb_SuggestsTheNearestVerb()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", "job", "lgs");

        Assert.StartsWith("error: unknown command 'lgs'\n(Did you mean logs?)\n", run.Stderr);
        Assert.Equal(1, run.Exit);
    }

    [Fact]
    public async Task Run_TypoedLongOption_SuggestsTheLongOption()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", "job", "logs", "--line", "3", "x");

        Assert.StartsWith("error: unknown option '--line'\n(Did you mean --lines?)\n", run.Stderr);
    }

    [Fact]
    public async Task Run_JobLogsWithNoName_ReportsTheMissingArgumentAndExitsOne()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", "job", "logs");

        Assert.StartsWith("error: missing required argument 'name'\n", run.Stderr);
        Assert.Equal(1, run.Exit);
    }

    [Fact]
    public async Task Run_DaemonWithNoVerb_WritesTheGroupHelpToStderrAndExitsOne()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon");

        Assert.StartsWith("Usage: dg daemon [options] [command]\n", run.Stderr);
        Assert.Equal("", run.Stdout);
        Assert.Equal(1, run.Exit);
    }

    [Theory]
    [InlineData("job", "Usage: dg daemon job [options] [command]")]
    [InlineData("autostart", "Usage: dg daemon autostart [options] [command]")]
    public async Task Run_FlatWordHelp_StartsWithTheDaemonUsageLine(string word, string usage)
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, word, "--help");

        Assert.StartsWith(usage + "\n", run.Stdout);
        Assert.Equal(0, run.Exit);
        Assert.Empty(home.ShimCalls);
    }

    [Fact]
    public async Task Run_FlatJobHelp_EqualsTheDaemonJobHelp()
    {
        Linux();
        using var home = new NativeHome();

        var flat = await RunAsync(home, true, "job", "--help");
        var full = await RunAsync(home, true, "daemon", "job", "--help");

        Assert.Equal(full.Stdout, flat.Stdout);
        Assert.Equal(0, flat.Exit);
    }

    [Fact]
    public async Task Run_DaemonVersionAlone_PrintsTheBuildVersionAndALineFeed()
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", "--version");

        Assert.Equal($"{FixtureVersion}\n", run.Stdout);
        Assert.Equal("", run.Stderr);
        Assert.Equal(0, run.Exit);
        Assert.Empty(home.ShimCalls);
    }

    [Theory]
    [InlineData("__complete")]
    [InlineData("__prestart")]
    public async Task Run_HiddenWord_RunsInDgCore(string word)
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, true, "daemon", word);

        Assert.Equal(0, run.Exit);
        Assert.Equal([$"daemon {word}"], home.ShimCalls);
    }

    [Fact]
    public async Task Run_JobSetupInAStampedHome_RunsNatively()
    {
        Linux();
        using var home = new NativeHome();
        home.WriteStamp(RepoVersion(), 16);

        var run = await RunAsync(home, true, "daemon", "job", "setup", "x");

        Assert.Empty(home.ShimCalls);
        Assert.StartsWith("dg home: ", run.Stderr);
    }

    public static TheoryData<bool, string[]> NoCoreCases() =>
        new()
        {
            { true, new[] { "daemon", "--help" } },
            { false, new[] { "daemon", "--help" } },
            { true, new[] { "daemon", "job", "--help" } },
            { false, new[] { "daemon", "job", "logs", "--bogus" } },
            { true, new[] { "daemon", "job", "lgs" } },
            { false, new[] { "daemon", "status", "extra" } },
            { true, new[] { "daemon" } },
            { false, new[] { "daemon" } },
            { true, new[] { "autostart" } },
            { false, new[] { "job" } },
        };

    [Theory]
    [MemberData(nameof(NoCoreCases))]
    public async Task Run_HelpOrUsageErrorWithTheNativeFlag_StartsNoCoreWhetherOrNotTheHomeIsStamped(bool stamped, string[] argv)
    {
        Linux();
        using var home = new NativeHome();
        if (stamped)
            home.WriteStamp(RepoVersion(), 16);

        var run = await RunAsync(home, true, argv);

        Assert.Empty(home.ShimCalls);
        Assert.NotEqual("", run.Stdout + run.Stderr);
    }

    public static TheoryData<string[]> UnsetFlagCases() =>
        new()
        {
            new[] { "daemon", "--help" },
            new[] { "daemon", "job", "logs", "--bogus" },
            new[] { "job", "--help" },
            new[] { "autostart", "--help" },
        };

    [Theory]
    [MemberData(nameof(UnsetFlagCases))]
    public async Task Run_NativeFlagZero_RunsInDgCoreWithTheOriginalArgv(string[] argv)
    {
        Linux();
        using var home = new NativeHome();

        var run = await RunAsync(home, native: false, argv);

        Assert.Equal(0, run.Exit);
        Assert.Equal([$"{argv[0]} {argv[1]}"], home.ShimCalls);
        Assert.Equal("", run.Stdout);
    }

    [Fact]
    public async Task Serve_WithTheNativeFlag_StartsTheNativeDaemonThroughTheDaemonCommand()
    {
        Linux();
        using var home = new NativeHome();
        var daemon = home.Start(NativeHome.FreePort());

        var handle = await daemon.WaitForPidFileAsync(home.Paths.PidPath);

        Assert.Equal(handle.GetProperty("pid").GetInt32(), daemon.ProcessId);
        Assert.Equal(Path.GetFullPath(daemon.Install), daemon.ExePath());
    }

    [Fact]
    public void Resolve_FlatWordsAndTheDaemonWord_AreNativeCommandsThatKeepTheRestOfArgv()
    {
        var route = CompositionRoot.BuildRoute(ProcessEnvironment.Capture());

        var job = Assert.IsType<Route.Native>(route.Resolve(["job", "x"]));
        var autostart = Assert.IsType<Route.Native>(route.Resolve(["autostart", "status"]));
        var daemon = Assert.IsType<Route.Native>(route.Resolve(["daemon", "job", "x"]));

        Assert.Equal("job", job.Command.Name);
        Assert.Equal(["x"], job.Args.ToArray());
        Assert.Equal("autostart", autostart.Command.Name);
        Assert.Equal(["status"], autostart.Args.ToArray());
        Assert.Equal("daemon", daemon.Command.Name);
        Assert.Equal(["job", "x"], daemon.Args.ToArray());
    }

    [Fact]
    public void Commands_DoNotRegisterTheOldDaemonServeName()
    {
        var names = CompositionRoot.Commands(ProcessEnvironment.Capture()).Select(command => command.Name).ToArray();

        Assert.DoesNotContain("daemon serve", names);
        Assert.Contains("daemon", names);
        Assert.Contains("job", names);
        Assert.Contains("autostart", names);
    }

    public static TheoryData<string[]> ByteCases() =>
        new()
        {
            new[] { "daemon", "--version" },
            new[] { "daemon", "job", "--help" },
            new[] { "daemon", "job", "logs", "--bogus" },
        };

    [Theory]
    [MemberData(nameof(ByteCases))]
    public async Task Run_HelpUsageAndVersionBytes_HaveLineFeedsOnlyAndNoByteOrderMark(string[] argv)
    {
        var host = FrontDoorHost.Shared;
        using var sandbox = new Sandbox();
        var entry = new ParityCase("daemon-help-bytes", argv, Env: new Dictionary<string, string> { ["DG_DAEMON_NATIVE"] = "1", ["DG_BUILD_VERSION"] = FixtureVersion });
        sandbox.Materialize(entry);

        var run = await Proc.RunAsync(
            host.WithoutCore,
            argv,
            sandbox.Env(entry, host, "echo"),
            sandbox.WorkingDirectory(entry),
            "",
            true,
            TimeSpan.FromSeconds(30)
        );

        foreach (var bytes in new[] { run.StdoutBytes, run.StderrBytes })
        {
            Assert.DoesNotContain((byte)'\r', bytes);
            Assert.False(bytes.Length >= 3 && bytes[0] == 0xEF && bytes[1] == 0xBB && bytes[2] == 0xBF);
        }
        Assert.True(run.StdoutBytes.Length + run.StderrBytes.Length > 0);
        Assert.NotEqual(ExitCodes.NotNative, run.Exit);
    }

    private static string RepoVersion() =>
        System.Text.RegularExpressions.Regex.Match(File.ReadAllText(Path.Combine(FrontDoorHost.Shared.RepoRoot, "pkg", "dg-daemon", "package.json")), "\"version\":\\s*\"([^\"]+)\"").Groups[1].Value;
}
