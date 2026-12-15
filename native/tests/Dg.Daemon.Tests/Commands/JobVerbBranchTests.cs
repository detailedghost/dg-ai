using Dg.Daemon.Commands;
using Dg.Daemon.Commands.Cli;
using Dg.Daemon.Jobs;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Commands;

public sealed class JobVerbBranchTests
{
    private sealed class EmptyStore : IJobStore
    {
        public StoredJob? JobByLabel(string label) => null;

        public System.Collections.Immutable.ImmutableArray<StoredJob> UnmovedJobs() => [];

        public bool DeleteJob(string id) => false;

        public void Dispose() { }
    }

    private static JobHost HostOf(LifecycleRig rig, Func<IJobStore>? store = null) =>
        new()
        {
            Lifecycle = rig.Host,
            Loopback = new Dg.Core.Daemon.LoopbackHttp(),
            OpenStore = store ?? (() => throw new InvalidOperationException("no store in a branch test")),
            StoreAvailable = () => true,
            IsTerminal = () => false,
            ReadLine = (_, _) => ValueTask.FromResult<string?>(null),
            OnInterrupt = _ => new MemoryStream(),
            Delay = (_, _) => Task.CompletedTask,
            Zone = TimeZoneInfo.Utc,
        };

    private static CliResult.Matched Parsed(string[] path, string[] arguments, string[] raw, Dictionary<string, OptionValue>? options = null) =>
        new(path, arguments, options ?? new Dictionary<string, OptionValue>(StringComparer.Ordinal), raw, Array.IndexOf(raw, "--"));

    private static void SeedConfig(LifecycleRig rig, string jobs)
    {
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllText(rig.Paths.DaemonConfigPath, "{\"jobsVersion\":2,\"jobs\":{" + jobs + "}}");
    }

    [Fact]
    public void EnableNative_EntryWithNoCredentials_ChoosesThePlainBranch()
    {
        using var rig = new LifecycleRig();
        SeedConfig(rig, """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/"} """);

        Assert.True(JobStateVerbs.EnableNative(HostOf(rig), Parsed(["job", "enable"], ["x"], ["job", "enable", "x"])));
    }

    [Fact]
    public void EnableNative_EntryThatListsCredentials_LeavesTheVerbToDgCore()
    {
        using var rig = new LifecycleRig();
        SeedConfig(rig, """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":["token"],"grant":"x"} """);

        Assert.False(JobStateVerbs.EnableNative(HostOf(rig), Parsed(["job", "enable"], ["x"], ["job", "enable", "x"])));
    }

    [Fact]
    public void EnableNative_ConfigThatIsNotJson_StaysNativeSoTheErrorFollowsTheHomeLine()
    {
        using var rig = new LifecycleRig();
        Directory.CreateDirectory(rig.Paths.DaemonDir);
        File.WriteAllText(rig.Paths.DaemonConfigPath, "{");

        Assert.True(JobStateVerbs.EnableNative(HostOf(rig), Parsed(["job", "enable"], ["x"], ["job", "enable", "x"])));
    }

    [Theory]
    [InlineData(
        """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":["a",null],"grant":"x"} """,
        "foo=FOO",
        "job update: \"credentials\" holds a name that is not valid under the grant: null"
    )]
    [InlineData(
        """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":["foo"],"grant":"x","credentialEnv":{"V":["foo"]}} """,
        "foo=V",
        "job update: environment variable \"V\" is bound to two credentials"
    )]
    [InlineData(
        """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":["foo"],"grant":"x","credentialEnv":{"V":1}} """,
        "foo=V",
        "job update: environment variable \"V\" is bound to two credentials"
    )]
    [InlineData(
        """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":[null],"grant":"x"} """,
        "token",
        "job update: \"credentials\" holds a name that is not valid under the grant: null"
    )]
    [InlineData(
        """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":["token"],"grant":"x","credentialEnv":{"TOKEN":["token"]}} """,
        "token=TOKEN",
        "job update: environment variable \"TOKEN\" is bound to two credentials"
    )]
    public async Task UpdateRunAsync_StoredCredentialValueThatIsNotAString_IsRejectedAndLeavesTheConfig(string jobs, string credential, string expected)
    {
        using var rig = new LifecycleRig();
        SeedConfig(rig, jobs);
        var before = await File.ReadAllBytesAsync(rig.Paths.DaemonConfigPath, TestContext.Current.CancellationToken);
        var options = new Dictionary<string, OptionValue>(StringComparer.Ordinal) { ["credential"] = new(new[] { credential }, OptionValue.Cli) };
        var parsed = Parsed(["job", "update"], ["x"], ["job", "update", "x", "--credential", credential], options);

        var failure = await Assert.ThrowsAsync<Dg.Daemon.Errors.DaemonCliException>(() => JobUpdateVerb.RunAsync(HostOf(rig), parsed, TestContext.Current.CancellationToken));

        Assert.Equal(expected, failure.Message);
        Assert.Equal(before, await File.ReadAllBytesAsync(rig.Paths.DaemonConfigPath, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task UpdateRunAsync_StringCredentialList_MergesWithoutDuplicatesAndKeepsTheGrant()
    {
        using var rig = new LifecycleRig();
        SeedConfig(rig, """ "x":{"continuous":true,"argv":["/bin/sleep","1"],"cwd":"/","credentials":["foo"],"grant":"x"} """);
        var values = new[] { "foo=FOO", "bar=BAR" };
        var options = new Dictionary<string, OptionValue>(StringComparer.Ordinal) { ["credential"] = new(values, OptionValue.Cli) };
        var parsed = Parsed(["job", "update"], ["x"], ["job", "update", "x", "--credential", values[0], "--credential", values[1]], options);

        await JobUpdateVerb.RunAsync(HostOf(rig), parsed, TestContext.Current.CancellationToken);

        var entry = System.Text.Json.Nodes.JsonNode.Parse(await File.ReadAllTextAsync(rig.Paths.DaemonConfigPath, TestContext.Current.CancellationToken))!["jobs"]!["x"]!;
        Assert.Equal(["foo", "bar"], entry["credentials"]!.AsArray().Select(item => item!.GetValue<string>()));
        Assert.Equal("x", entry["grant"]!.GetValue<string>());
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public async Task JobAdd_ExecutableWithOnlyAnotherUsersExecuteBit_ExitsOneAndLeavesTheConfig()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.UserName == "root", "effective access needs a non-root unix user");
        using var rig = new LifecycleRig();
        SeedConfig(rig, "");
        var file = Path.Combine(rig.Root, "semi");
        File.WriteAllText(file, "#!/bin/sh\n");
        File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherExecute);
        var before = await File.ReadAllBytesAsync(rig.Paths.DaemonConfigPath, TestContext.Current.CancellationToken);

        var exit = await rig.RunWithAsync(handlers => JobVerbs.Register(handlers, () => HostOf(rig, () => new EmptyStore())), "job", "add", "--name", "x", "--continuous", "--cwd", rig.Root, "--", file);

        Assert.Equal(1, exit);
        Assert.EndsWith($"\ndg daemon: job add: file is not executable: {file}\n", rig.Stderr);
        Assert.Equal(before, await File.ReadAllBytesAsync(rig.Paths.DaemonConfigPath, TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData(new[] { "job", "add", "./folder" }, new[] { "./folder" }, true)]
    [InlineData(new[] { "job", "add", "https://example.org/r.git", "--", "extra" }, new[] { "https://example.org/r.git", "extra" }, true)]
    [InlineData(new[] { "job", "add", "--name", "x", "--", "/bin/true" }, new[] { "/bin/true" }, false)]
    [InlineData(new[] { "job", "add", "--name", "x", "--", "/bin/sh", "-c", "exit 0" }, new[] { "/bin/sh", "-c", "exit 0" }, false)]
    [InlineData(new[] { "job", "add", "--name", "x", "--" }, new string[0], false)]
    public void HasPositionalSource_ArgumentsBeforeTheBareDash_AreCountedAsBunPositionalSourceDoes(string[] raw, string[] arguments, bool expected)
    {
        Assert.Equal(expected, JobAddVerb.HasPositionalSource(Parsed(["job", "add"], arguments, raw)));
    }

    [Fact]
    public void ResolveExecutable_RelativePathEntry_ReturnsAnAbsolutePathAsBunWhichDoes()
    {
        if (OperatingSystem.IsWindows())
            Assert.Skip("executable bits are POSIX");
        using var rig = new LifecycleRig();
        var bin = Path.Combine(rig.Root, "relbin");
        Directory.CreateDirectory(bin);
        var tool = Path.Combine(bin, "dg-rel-tool");
        File.WriteAllText(tool, "#!/bin/sh\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(tool, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        rig.Env["PATH"] = Path.GetRelativePath(Environment.CurrentDirectory, bin);

        var resolved = JobSupport.ResolveExecutable(HostOf(rig), "dg-rel-tool", "dg job:");

        Assert.Equal(Path.GetFullPath(tool), resolved);
    }

    [Fact]
    public async Task StateOf_FifoNamedPackageJson_IsInvalidWithoutBlocking()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux() || OperatingSystem.IsMacOS(), "FIFOs need a POSIX host");
        using var rig = new LifecycleRig();
        var folder = Path.Combine(rig.Root, "src");
        Directory.CreateDirectory(folder);
        using (var make = System.Diagnostics.Process.Start("mkfifo", Path.Combine(folder, "package.json")))
            await make!.WaitForExitAsync(TestContext.Current.CancellationToken);
        var record = new PathSourceRecord(folder, ["x"], "hash", Dg.Core.Json.JsValue.Null, null, SourceMarks.None);

        var state = Task.Run(() => JobSourceRecords.StateOf(HostOf(rig), "src", record), TestContext.Current.CancellationToken);
        var first = await Task.WhenAny(state, Task.Delay(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken));

        Assert.True(first == state, "a FIFO package.json blocked the state check");
        Assert.Equal("invalid", await state);
    }

    private static string RelativeToolIn(out string directory, out string tool)
    {
        var name = $"dg-relpath-{Guid.NewGuid():N}";
        directory = Path.Combine(Environment.CurrentDirectory, name);
        Directory.CreateDirectory(directory);
        tool = Path.Combine(directory, "review-tool");
        File.WriteAllText(tool, "#!/bin/sh\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(tool, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute | UnixFileMode.GroupRead | UnixFileMode.GroupExecute | UnixFileMode.OtherRead | UnixFileMode.OtherExecute);
        return name;
    }

    [Fact]
    public void ResolveExecutable_RelativePathEntryInsideTheCurrentDirectory_ReturnsARootedFullPath()
    {
        if (OperatingSystem.IsWindows())
            Assert.Skip("executable bits are POSIX");
        using var rig = new LifecycleRig();
        var relative = RelativeToolIn(out var directory, out var tool);
        try
        {
            rig.Env["PATH"] = relative;

            var resolved = JobSupport.ResolveExecutable(HostOf(rig), "review-tool", "dg job:");

            Assert.True(Path.IsPathRooted(resolved));
            Assert.Equal(Path.GetFullPath(tool), resolved);
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }

    [Fact]
    public async Task JobAdd_ContinuousWithARelativePathEntryAndAnotherCwd_StoresTheAbsoluteExecutable()
    {
        if (OperatingSystem.IsWindows())
            Assert.Skip("executable bits are POSIX");
        using var rig = new LifecycleRig();
        var relative = RelativeToolIn(out var directory, out var tool);
        try
        {
            SeedConfig(rig, "");
            rig.Env["PATH"] = relative;
            var other = Path.Combine(rig.Root, "other-cwd");
            Directory.CreateDirectory(other);

            var exit = await rig.RunWithAsync(handlers => JobVerbs.Register(handlers, () => HostOf(rig, () => new EmptyStore())), "job", "add", "--name", "review-tool", "--continuous", "--cwd", other, "--", "review-tool");

            Assert.True(exit == 0, rig.Stderr + rig.Stdout);
            var stored = System.Text.Json.Nodes.JsonNode.Parse(File.ReadAllText(rig.Paths.DaemonConfigPath))!["jobs"]!["review-tool"]!["argv"]![0]!.GetValue<string>();
            Assert.Equal(0, exit);
            Assert.True(Path.IsPathRooted(stored));
            Assert.Equal(Path.GetFullPath(tool), stored);
            Assert.True(File.Exists(stored));
        }
        finally
        {
            Directory.Delete(directory, recursive: true);
        }
    }
}
