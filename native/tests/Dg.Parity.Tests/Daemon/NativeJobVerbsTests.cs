using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Files;
using Dg.Parity.Tests.Harness;
using static Dg.Parity.Tests.Daemon.JobVerbRig;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeJobVerbsTests
{
    private static readonly string[] Shell = ["/bin/sh", "-c", "exit 0"];

    private static string[] Add(string name, string[] flags, string[]? command = null) =>
        ["job", "add", "--name", name, .. flags, "--cwd", Root, "--", .. command ?? Shell];

    private static Action<NativeHome> Jobs(params string[] names) =>
        home => SeedConfig(home, h => new JsonObject(names.Select(name => KeyValuePair.Create<string, JsonNode?>(name, Sleeper(h, enabled: name.StartsWith("on", StringComparison.Ordinal))))));

    private static Action<NativeHome> JobsAndLog(string log, params string[] names) =>
        home =>
        {
            Jobs(names)(home);
            WriteLog(home, names[0], log);
        };


    private static Action<NativeHome> CredentialJob(JsonNode? credentials, JsonNode? credentialEnv = null) =>
        home => SeedConfig(home, h =>
        {
            var entry = Sleeper(h);
            entry["credentials"] = credentials?.DeepClone();
            entry["grant"] = "x";
            if (credentialEnv is not null)
                entry["credentialEnv"] = credentialEnv.DeepClone();
            return new JsonObject { ["x"] = entry };
        });

    private static readonly string Numbered = string.Concat(Enumerable.Range(1, 100).Select(n => $"line {n}\n"));

    private static readonly JobCase[] Cases =
    [
        new("add-continuous", Add("x", ["--continuous"]), Jobs()),
        new("add-continuous-env-and-timeout", Add("x", ["--continuous", "--env", "PATH", "--env", "PATH", "--stop-timeout", "30s"]), Jobs()),
        new("add-every-feed-timeout", Add("x", ["--every", "15m", "--feed", "--timeout", "5m"]), Jobs()),
        new("add-schedule", Add("x", ["--schedule", "0 9 * * 1-5"]), Jobs()),
        new("add-schedule-with-every", Add("x", ["--schedule", "0 9 * * 1-5", "--every", "15m"]), Jobs()),
        new("add-continuous-with-every", Add("x", ["--continuous", "--every", "15m"]), Jobs()),
        new("add-no-mode", Add("x", []), Jobs()),
        new("add-no-command", ["job", "add", "--name", "x", "--continuous", "--cwd", Root, "--"], Jobs()),
        new("add-bad-name", Add("Bad_Name", ["--continuous"]), Jobs()),
        new("add-env-with-value", Add("x", ["--continuous", "--env", "A=b"]), Jobs()),
        new("add-feed-on-continuous", Add("x", ["--continuous", "--feed"]), Jobs()),
        new("add-duplicate-name", Add("x", ["--continuous"]), Jobs("x")),
        new("add-prefix-taken-by-grant", Add("shared", ["--continuous"]), home => SeedConfig(home, h => new JsonObject { ["other"] = new JsonObject { ["continuous"] = true, ["argv"] = new JsonArray("/bin/sleep", "1"), ["cwd"] = h.Root, ["grant"] = "shared" } })),
        new("add-bad-cwd", ["job", "add", "--name", "x", "--continuous", "--cwd", $"{Root}/nope", "--", .. Shell], Jobs()),
        new("add-executable-not-found", Add("x", ["--continuous"], [$"{Root}/missing"]), Jobs()),
        new("add-executable-not-executable", Add("x", ["--continuous"], [$"{Root}/plain.txt"]), home =>
        {
            Jobs()(home);
            File.WriteAllText(Path.Combine(home.Root, "plain.txt"), "text");
            File.SetUnixFileMode(Path.Combine(home.Root, "plain.txt"), UnixFileMode.UserRead | UnixFileMode.UserWrite);
        }),
        new("add-executable-mode-641", Add("x", ["--continuous"], [$"{Root}/semi"]), home =>
        {
            Jobs()(home);
            var path = Path.Combine(home.Root, "semi");
            File.WriteAllText(path, "#!/bin/sh\n");
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherExecute);
        }),
        new("add-executable-not-on-path", Add("x", ["--continuous"], ["no-such-executable-for-job-add"]), Jobs()),
        new("remove-existing", ["job", "remove", "x"], Jobs("x", "y")),
        new("remove-unknown", ["job", "remove", "ghost"], Jobs("x")),
        new("list-empty", ["job", "list"], Jobs()),
        new("list-seeded", ["job", "list"], Jobs("x", "on-y")),
        new("list-json-seeded", ["job", "list", "--json"], Jobs("x", "on-y")),
        new("status-all", ["job", "status"], Jobs("x", "on-y")),
        new("status-named-json", ["job", "status", "x", "--json"], Jobs("x", "on-y")),
        new("status-unknown", ["job", "status", "ghost"], Jobs("x")),
        new("disable-enabled", ["job", "disable", "on-y"], Jobs("x", "on-y")),
        new("disable-unknown", ["job", "disable", "ghost"], Jobs("x")),
        new("enable-setup-refused", ["job", "enable", "x", "--setup", "-"], Jobs("x")),
        new("start-no-daemon", ["job", "start", "x"], Jobs("x")),
        new("stop-no-daemon", ["job", "stop", "x"], Jobs("x")),
        new("restart-no-daemon", ["job", "restart", "x"], Jobs("x")),
        new("update-every", ["job", "update", "x", "--every", "30m"], home => SeedConfig(home, h => new JsonObject { ["x"] = new JsonObject { ["every"] = "15m", ["argv"] = new JsonArray("/bin/sh", "-c", "exit 0"), ["cwd"] = h.Root } })),
        new("update-credentials-null-member", ["job", "update", "x", "--credential", "foo=FOO"], CredentialJob(new JsonArray("a", null))),
        new("update-credential-env-array-value", ["job", "update", "x", "--credential", "foo=V"], CredentialJob(new JsonArray("foo"), new JsonObject { ["V"] = new JsonArray("foo") })),
        new("update-credential-env-number-value", ["job", "update", "x", "--credential", "foo=V"], CredentialJob(new JsonArray("foo"), new JsonObject { ["V"] = 1 })),
        new("update-credentials-merge", ["job", "update", "x", "--credential", "foo=FOO", "--credential", "bar=BAR"], CredentialJob(new JsonArray("foo"))),
        new("update-nothing-to-change", ["job", "update", "x"], Jobs("x")),
        new("update-unknown", ["job", "update", "ghost", "--every", "1m"], Jobs("x")),
        new("update-bad-timeout", ["job", "update", "x", "--timeout", "soon"], Jobs("x")),
        new("logs-default-tail-of-40", ["job", "logs", "x"], JobsAndLog(Numbered, "x")),
        new("logs-n-5", ["job", "logs", "x", "-n", "5"], JobsAndLog(Numbered, "x")),
        new("logs-lines-long-option", ["job", "logs", "x", "--lines", "5"], JobsAndLog(Numbered, "x")),
        new("logs-n-0", ["job", "logs", "x", "-n", "0"], JobsAndLog(Numbered, "x")),
        new("logs-n-abc", ["job", "logs", "x", "-n", "abc"], JobsAndLog(Numbered, "x")),
        new("logs-n-1-point-5", ["job", "logs", "x", "-n", "1.5"], JobsAndLog(Numbered, "x")),
        new("logs-n-007", ["job", "logs", "x", "-n", "007"], JobsAndLog(Numbered, "x")),
        new("logs-n-exponent", ["job", "logs", "x", "-n", "1e1"], JobsAndLog(Numbered, "x")),
        new("logs-last-line-without-newline", ["job", "logs", "x"], JobsAndLog("one\ntwo\npart", "x")),
        new("logs-missing-log", ["job", "logs", "x"], Jobs("x")),
        new("logs-unknown-job-before-lines-check", ["job", "logs", "ghost", "-n", "0"], Jobs("x")),
    ];

    public static TheoryData<string> Names()
    {
        var data = new TheoryData<string>();
        foreach (var item in Cases)
            data.Add(item.Name);
        return data;
    }

    private static async Task<(RunResult Bun, RunResult Native, NativeHome BunHome, NativeHome NativeHome, int Port)> BothAsync(JobCase item)
    {
        var bun = new NativeHome();
        var native = new NativeHome();
        var port = NativeHome.FreePort();
        item.Seed(bun);
        item.Seed(native);
        Stamp(native);
        var expected = await BunAsync(bun, port, item.Argv);
        var actual = await NativeAsync(native, port, item.Argv);
        return (expected, actual, bun, native, port);
    }

    [Fact]
    public void Cases_NameEachCaseOnce()
    {
        Assert.Equal(Cases.Length, Cases.Select(item => item.Name).Distinct(StringComparer.Ordinal).Count());
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Verb_SeededHome_GivesTheBunStdoutStderrExitCodeAndConfigBytes(string name)
    {
        Linux();
        var item = Cases.Single(candidate => candidate.Name == name);
        var (bun, native, bunHome, nativeHome, port) = await BothAsync(item);
        try
        {
            Assert.Equal(Normalize(bun.Stdout, bunHome, port), Normalize(native.Stdout, nativeHome, port));
            Assert.Equal(Normalize(bun.Stderr, bunHome, port), Normalize(native.Stderr, nativeHome, port));
            Assert.Equal(bun.Exit, native.Exit);
            Assert.Equal(Normalize(ConfigText(bunHome), bunHome, port), Normalize(ConfigText(nativeHome), nativeHome, port));
            AssertNoJobShim(nativeHome);
        }
        finally
        {
            KillRecorded(bunHome);
            KillRecorded(nativeHome);
            bunHome.Dispose();
            nativeHome.Dispose();
        }
    }

    [Fact]
    public async Task JobAdd_PlainCommandWithNoDaemon_WritesTheEntryAndPointsToEnable()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);

        var result = await NativeAsync(home, NativeHome.FreePort(), Add("x", ["--continuous"]));

        Assert.Equal(0, result.Exit);
        Assert.Equal("added job \"x\"\nnext: dg job enable x\n", result.Stdout);
        var entry = JsonNode.Parse(ConfigText(home))!["jobs"]!["x"]!;
        Assert.True(entry["continuous"]!.GetValue<bool>());
        Assert.Equal(home.Root, entry["cwd"]!.GetValue<string>());
        Assert.False(File.Exists(home.Paths.PidPath));
        AssertNoJobShim(home);
    }

    [Fact]
    public async Task JobRemove_ExistingJobWithNoDaemon_DropsOnlyThatEntry()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        Jobs("x", "y")(home);

        var result = await NativeAsync(home, NativeHome.FreePort(), ["job", "remove", "x"]);

        Assert.Equal(0, result.Exit);
        var jobs = JsonNode.Parse(ConfigText(home))!["jobs"]!.AsObject();
        Assert.Equal(["y"], jobs.Select(pair => pair.Key));
        Assert.False(File.Exists(home.Paths.PidPath));
        AssertNoJobShim(home);
    }

    [Fact]
    public async Task JobAdd_TwoRunsAtTheSameTime_BothEntriesLandInTheConfig()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var port = NativeHome.FreePort();

        var results = await Task.WhenAll(
            NativeAsync(home, port, Add("a", ["--continuous"])),
            NativeAsync(home, port, Add("b", ["--continuous"])),
            NativeAsync(home, port, Add("c", ["--every", "5m"]))
        );

        Assert.All(results, result => Assert.Equal(0, result.Exit));
        var jobs = JsonNode.Parse(ConfigText(home))!["jobs"]!.AsObject();
        Assert.Equal(["a", "b", "c"], jobs.Select(pair => pair.Key).Order(StringComparer.Ordinal));
        AssertNoJobShim(home);
    }

    [Fact]
    public async Task JobAdd_ConfigLockHeldByAnotherProcess_WaitsForTheLockThenWrites()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var port = NativeHome.FreePort();
        var held = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        var holder = Task.Run(async () =>
            await InstallLock.WithAsync(
                Path.GetDirectoryName(home.Paths.DaemonConfigPath)!,
                async () =>
                {
                    held.SetResult();
                    await release.Task;
                    return 0;
                }
            ));
        await held.Task;

        var running = NativeAsync(home, port, Add("x", ["--continuous"]));
        await Task.Delay(800, TestContext.Current.CancellationToken);
        var early = running.IsCompleted;
        var before = ConfigText(home);
        release.SetResult();
        await holder;
        var result = await running;

        Assert.False(early);
        Assert.DoesNotContain("\"x\"", before);
        Assert.Equal(0, result.Exit);
        Assert.NotNull(JsonNode.Parse(ConfigText(home))!["jobs"]!["x"]);
        AssertNoJobShim(home);
    }

    [Fact]
    public async Task JobList_AndDaemonJobList_PrintTheSameOutput()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        Jobs("x", "on-y")(home);
        var port = NativeHome.FreePort();

        var flat = await NativeAsync(home, port, ["job", "list"]);
        var grouped = await NativeAsync(home, port, ["daemon", "job", "list"]);

        Assert.Equal(0, flat.Exit);
        Assert.Equal(flat.Stdout, grouped.Stdout);
        Assert.Equal(flat.Stderr, grouped.Stderr);
        Assert.Equal(flat.Exit, grouped.Exit);
        AssertNoJobShim(home);
    }

    [Fact]
    public async Task JobListText_HomeLine_NamesTheHomeAndNoDaemonOnStderrOnly()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        Jobs("x")(home);

        var result = await NativeAsync(home, NativeHome.FreePort(), ["job", "list"]);

        Assert.Equal(1, result.Stderr.Split('\n').Count(line => line.StartsWith("dg home:", StringComparison.Ordinal)));
        Assert.Contains($"dg home: {home.DgHome}; daemon: not running", result.Stderr, StringComparison.Ordinal);
        Assert.DoesNotContain("dg home:", result.Stdout, StringComparison.Ordinal);
        AssertNoJobShim(home);
    }

    [Fact]
    public async Task Job_HomeWithNoStamp_FallsBackToDgCoreAndPrintsWhatBunPrints()
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        Jobs("x")(bunHome);
        Jobs("x")(home);
        var port = NativeHome.FreePort();

        var expected = await BunAsync(bunHome, port, ["job", "list"]);
        var actual = await NativeAsync(home, port, ["job", "list"]);

        Assert.Contains("job list", home.ShimCalls);
        Assert.Equal(Normalize(expected.Stdout, bunHome, port), Normalize(actual.Stdout, home, port));
        Assert.Equal(expected.Exit, actual.Exit);
    }

    [Theory]
    [InlineData("list")]
    [InlineData("add")]
    public async Task JobScheduleVerbs_NoSqliteLibraryBesideDg_FallBackToDgCoreWithNoNativeOutput(string verb)
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        Jobs()(bunHome);
        Jobs()(home);
        Stamp(home);
        foreach (var library in Directory.GetFiles(Path.GetDirectoryName(home.Install)!, "*e_sqlite3*", SearchOption.AllDirectories))
            File.Delete(library);
        string[] argv = verb == "list" ? ["job", "list"] : Add("s", ["--every", "15m"]);
        var port = NativeHome.FreePort();

        var expected = await BunAsync(bunHome, port, argv);
        var actual = await NativeAsync(home, port, argv);

        Assert.Contains($"job {verb}", home.ShimCalls);
        Assert.Equal(Normalize(expected.Stdout, bunHome, port), Normalize(actual.Stdout, home, port));
        Assert.Equal(Normalize(expected.Stderr, bunHome, port), Normalize(actual.Stderr, home, port));
        Assert.Equal(expected.Exit, actual.Exit);
    }

    [Fact]
    public async Task JobAdd_FolderSource_RunsInDgCoreAndPrintsWhatBunPrints()
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        foreach (var each in new[] { bunHome, home })
        {
            Jobs()(each);
            Directory.CreateDirectory(Path.Combine(each.Root, "folder"));
        }
        Stamp(home);
        string[] argv = ["job", "add", $"{Root}/folder"];
        var port = NativeHome.FreePort();

        var expected = await BunAsync(bunHome, port, argv);
        var actual = await NativeAsync(home, port, argv);

        Assert.Contains("job add", home.ShimCalls);
        Assert.Equal(Normalize(expected.Stdout, bunHome, port), Normalize(actual.Stdout, home, port));
        Assert.Equal(Normalize(expected.Stderr, bunHome, port), Normalize(actual.Stderr, home, port));
        Assert.Equal(expected.Exit, actual.Exit);
    }

    [Fact]
    public async Task JobEnable_PlainJobWithNoDaemon_StartsANativeDaemonAndPrintsTheEnabledLineAndTheRunningRow()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        Jobs("x")(home);
        try
        {
            var result = await NativeAsync(home, NativeHome.FreePort(), ["job", "enable", "x"], TimeSpan.FromSeconds(90));

            Assert.Equal(0, result.Exit);
            Assert.StartsWith("enabled job \"x\"\n", result.Stdout, StringComparison.Ordinal);
            Assert.Contains("running", result.Stdout, StringComparison.Ordinal);
            Assert.True(JsonNode.Parse(ConfigText(home))!["jobs"]!["x"]!["enabled"]!.GetValue<bool>());
            var pid = JsonDocument.Parse(File.ReadAllText(home.Paths.PidPath)).RootElement.GetProperty("pid").GetInt32();
            Assert.Equal(Path.GetFullPath(home.Install), File.ResolveLinkTarget($"/proc/{pid}/exe", true)!.FullName);
            AssertNoJobShim(home);
        }
        finally
        {
            KillRecorded(home);
        }
    }

    [Fact]
    public async Task JobAdd_NoMarkAndNoDaemon_StartsANativeDaemonTheMarkAppearsAndTheVerbRuns()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home, mark: false);
        var port = NativeHome.FreePort();
        try
        {
            var result = await NativeAsync(home, port, Add("x", ["--continuous"]), TimeSpan.FromSeconds(90));

            Assert.Equal(0, result.Exit);
            var config = JsonNode.Parse(ConfigText(home))!;
            Assert.NotNull(config["jobsVersion"]);
            Assert.NotNull(config["jobs"]!["x"]);
            var pid = JsonDocument.Parse(File.ReadAllText(home.Paths.PidPath)).RootElement.GetProperty("pid").GetInt32();
            Assert.Equal(Path.GetFullPath(home.Install), File.ResolveLinkTarget($"/proc/{pid}/exe", true)!.FullName);
        }
        finally
        {
            KillRecorded(home);
        }
    }

    [Fact]
    public async Task JobAdd_LiveDaemonThatLeftNoMark_FailsWithTheBunMarkMissingTextAndWritesNothing()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var port = NativeHome.FreePort();
        var daemon = home.Start(port);
        try
        {
            await daemon.WaitForPidFileAsync(home.Paths.PidPath);
            SeedConfig(home, mark: false);
            var before = ConfigText(home);
            var expected = await BunAsync(home, port, Add("x", ["--continuous"]), TimeSpan.FromSeconds(90));

            var actual = await NativeAsync(home, port, Add("x", ["--continuous"]), TimeSpan.FromSeconds(90));

            Assert.Equal(1, expected.Exit);
            Assert.Contains("did not write the mark; see the daemon log", expected.Stderr, StringComparison.Ordinal);
            Assert.Equal(expected.Exit, actual.Exit);
            Assert.Equal(expected.Stderr, actual.Stderr);
            Assert.Equal(before, ConfigText(home));
            AssertNoJobShim(home);
        }
        finally
        {
            await daemon.StopAsync();
        }
    }
    [Fact]
    public async Task BunJobAdd_ConfigLockHeldByANativeProcess_WaitsForTheLockThenWrites()
    {
        Linux();
        using var home = new NativeHome();
        SeedConfig(home);
        var port = NativeHome.FreePort();
        var held = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        var holder = Task.Run(async () =>
            await InstallLock.WithAsync(
                Path.GetDirectoryName(home.Paths.DaemonConfigPath)!,
                async () =>
                {
                    held.SetResult();
                    await release.Task;
                    return 0;
                }
            ));
        await held.Task;

        var running = BunAsync(home, port, Add("x", ["--continuous"]));
        await Task.Delay(800, TestContext.Current.CancellationToken);
        var early = running.IsCompleted;
        var before = ConfigText(home);
        release.SetResult();
        await holder;
        var result = await running;

        Assert.False(early);
        Assert.DoesNotContain("\"x\"", before);
        Assert.Equal(0, result.Exit);
        Assert.NotNull(JsonNode.Parse(ConfigText(home))!["jobs"]!["x"]);
    }

    private const string GitSources =
        """{"repo":{"kind":"git","url":"https://example.org/r.git","ref":"main","sha":"aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa","jobs":[JOBS],"declarationHash":"h","credentials":{}}}""";

    private static void SeedSourced(NativeHome home, string jobs)
    {
        Jobs("a", "b")(home);
        Directory.CreateDirectory(home.Paths.JobsDir);
        File.WriteAllText(home.Paths.JobSourcesPath, GitSources.Replace("JOBS", jobs, StringComparison.Ordinal) + "\n");
    }

    [Fact]
    public async Task JobUpdate_GitSourcedJob_RunsInDgCoreAndPrintsWhatBunPrints()
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        SeedSourced(bunHome, "\"a\",\"b\"");
        SeedSourced(home, "\"a\",\"b\"");
        Stamp(home);
        var port = NativeHome.FreePort();
        string[] argv = ["job", "update", "a", "--every", "5m"];

        var expected = await BunAsync(bunHome, port, argv);
        var actual = await NativeAsync(home, port, argv);

        Assert.Contains("job update", home.ShimCalls);
        Assert.Equal(Normalize(expected.Stdout, bunHome, port), Normalize(actual.Stdout, home, port));
        Assert.Equal(Normalize(expected.Stderr, bunHome, port), Normalize(actual.Stderr, home, port));
        Assert.Equal(expected.Exit, actual.Exit);
    }

    [Theory]
    [InlineData("\"a\",\"b\"")]
    [InlineData("\"a\"")]
    public async Task JobRemove_GitSourcedJob_LeavesTheSourcesBytesThatBunLeavesWithNoDgCore(string jobs)
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        SeedSourced(bunHome, jobs);
        SeedSourced(home, jobs);
        Stamp(home);
        var port = NativeHome.FreePort();
        string[] argv = ["job", "remove", "a"];

        var expected = await BunAsync(bunHome, port, argv);
        var actual = await NativeAsync(home, port, argv);

        AssertNoJobShim(home);
        Assert.Equal(0, expected.Exit);
        Assert.Equal(expected.Exit, actual.Exit);
        Assert.Equal(Normalize(expected.Stdout, bunHome, port), Normalize(actual.Stdout, home, port));
        Assert.Equal(Normalize(expected.Stderr, bunHome, port), Normalize(actual.Stderr, home, port));
        Assert.Equal(File.ReadAllBytes(bunHome.Paths.JobSourcesPath), File.ReadAllBytes(home.Paths.JobSourcesPath));
        Assert.Equal(Normalize(ConfigText(bunHome), bunHome, port), Normalize(ConfigText(home), home, port));
    }

    [Fact]
    public async Task JobEnable_EntryThatListsCredentials_RunsInDgCoreAndPrintsWhatBunPrints()
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        foreach (var each in new[] { bunHome, home })
        {
            SeedConfig(
                each,
                h =>
                {
                    var entry = Sleeper(h);
                    entry["credentials"] = new JsonArray("token");
                    entry["grant"] = "x";
                    return new JsonObject { ["x"] = entry };
                }
            );
        }
        Stamp(home);
        var bunPort = NativeHome.FreePort();
        var port = NativeHome.FreePort();
        string[] argv = ["job", "enable", "x"];

        try
        {
            var expected = await BunAsync(bunHome, bunPort, argv);
            var actual = await NativeAsync(home, port, argv);

            Assert.Contains("job enable", home.ShimCalls);
            Assert.Equal(Normalize(expected.Stdout, bunHome, bunPort), Normalize(actual.Stdout, home, port));
            Assert.Equal(Normalize(expected.Stderr, bunHome, bunPort), Normalize(actual.Stderr, home, port));
            Assert.Equal(expected.Exit, actual.Exit);
        }
        finally
        {
            KillRecorded(bunHome);
            KillRecorded(home);
        }
    }

    [Fact]
    public async Task JobAdd_RelativePathEntryAndAnotherCwd_WritesTheConfigBytesBunWrites()
    {
        Linux();
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        Jobs()(bunHome);
        Jobs()(home);
        Stamp(home);
        var work = Path.Combine(Path.GetTempPath(), $"dg-job-relpath-{Guid.NewGuid():N}");
        var bin = Path.Combine(work, "relbin");
        Directory.CreateDirectory(bin);
        var other = Path.Combine(work, "other-cwd");
        Directory.CreateDirectory(other);
        var tool = Path.Combine(bin, "review-tool");
        File.WriteAllText(tool, "#!/bin/sh\nexit 0\n");
        File.SetUnixFileMode(tool, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var port = NativeHome.FreePort();
        string[] argv = ["job", "add", "--name", "review-tool", "--continuous", "--cwd", other, "--", "review-tool"];
        try
        {
            var bunEnv = EnvOf(bunHome, port, native: false);
            bunEnv["PATH"] = $"relbin{Path.PathSeparator}{bunEnv["PATH"]}";
            var nativeEnv = EnvOf(home, port, native: true);
            nativeEnv["PATH"] = $"relbin{Path.PathSeparator}{nativeEnv["PATH"]}";

            var expected = await Proc.RunAsync(FrontDoorHost.Shared.Bun, [BunEntry, .. argv], bunEnv, work, "", true, Limit);
            var actual = await Proc.RunAsync(home.Install, argv, nativeEnv, work, "", true, Limit);

            Assert.Equal(0, expected.Exit);
            Assert.Equal(expected.Exit, actual.Exit);
            Assert.Equal(File.ReadAllBytes(bunHome.Paths.DaemonConfigPath), File.ReadAllBytes(home.Paths.DaemonConfigPath));
            AssertNoJobShim(home);
        }
        finally
        {
            Directory.Delete(work, recursive: true);
        }
    }

    private static void SeedFifoSource(NativeHome home)
    {
        var folder = Path.Combine(home.Root, "fifo-source");
        Directory.CreateDirectory(folder);
        using var made = System.Diagnostics.Process.Start("mkfifo", Path.Combine(folder, "package.json"))!;
        made.WaitForExit();
        Assert.Equal(0, made.ExitCode);
        SeedConfig(home, h => new JsonObject { ["x"] = Sleeper(h) });
        Directory.CreateDirectory(home.Paths.JobsDir);
        var hash = new string('a', 64);
        File.WriteAllText(
            home.Paths.JobSourcesPath,
            $$$"""{"src":{"kind":"path","path":"{{{folder}}}","jobs":["x"],"credentials":{},"declarationHash":"{{{hash}}}"}}""" + "\n"
        );
    }

    [Fact]
    public async Task JobList_SourcePackageJsonIsAFifo_PrintsWhatBunPrintsWithoutHanging()
    {
        Linux();
        if (!File.Exists("/usr/bin/mkfifo") && !File.Exists("/bin/mkfifo"))
            Assert.Skip("mkfifo is not available");
        using var bunHome = new NativeHome();
        using var home = new NativeHome();
        SeedFifoSource(bunHome);
        SeedFifoSource(home);
        Stamp(home);
        var port = NativeHome.FreePort();
        string[] argv = ["job", "list"];

        var expected = await BunAsync(bunHome, port, argv, TimeSpan.FromSeconds(30));
        var actual = await NativeAsync(home, port, argv, TimeSpan.FromSeconds(30));

        Assert.Contains("source invalid", expected.Stdout, StringComparison.Ordinal);
        Assert.Equal(Normalize(expected.Stdout, bunHome, port), Normalize(actual.Stdout, home, port));
        Assert.Equal(Normalize(expected.Stderr, bunHome, port), Normalize(actual.Stderr, home, port));
        Assert.Equal(expected.Exit, actual.Exit);
    }
}
