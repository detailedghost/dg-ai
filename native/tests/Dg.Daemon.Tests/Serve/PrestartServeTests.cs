using System.Net;
using System.Net.Sockets;
using Dg.Core.Abstractions;
using Dg.Daemon.Gate;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Serve;

public sealed class PrestartServeTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);
    private static readonly string[] OneShot = ["daemon", "__prestart"];

    private static bool PortAcceptsConnections(int port)
    {
        using var client = new TcpClient();
        try
        {
            client.Connect(IPAddress.Loopback, port);
            return true;
        }
        catch (SocketException)
        {
            return false;
        }
    }

    private static void PortIsFree(int port)
    {
        using var probe = new TcpListener(IPAddress.Loopback, port);
        probe.Start();
    }

    private static void CreateDbAt(StoreHome home, int version)
    {
        Directory.CreateDirectory(home.Paths.DaemonDir);
        using var raw = RawDb.Create(home.DbPath);
        RawDb.Run(raw, "CREATE TABLE placeholder (id INTEGER PRIMARY KEY) STRICT");
        RawDb.Run(raw, $"PRAGMA user_version = {version}");
    }

    private sealed record Snapshot(
        bool OwnerToken,
        bool DaemonId,
        bool KeyFile,
        bool Database,
        bool PidFile,
        bool LogDir,
        bool DaemonDir,
        bool PortOpen
    );

    private static Snapshot Observe(IReadOnlyDictionary<string, string?> env, int port)
    {
        var paths = FakeCoreRunner.PathsOf(env);
        return new Snapshot(
            File.Exists(Path.Combine(paths.DaemonDir, "owner.token")),
            File.Exists(Path.Combine(paths.DaemonDir, "daemon-id")),
            File.Exists(paths.KeyPath),
            File.Exists(paths.DbPath),
            File.Exists(paths.PidPath),
            Directory.Exists(paths.LogDir),
            Directory.Exists(paths.DaemonDir),
            PortAcceptsConnections(port)
        );
    }

    [Fact]
    public async Task Serve_NoStamp_RunsTheOneShotBeforeAnyKeyTokenIdStoreLogOrBindWork()
    {
        Snapshot? seen = null;
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            seen = Observe(holder!.Env, holder.Port);
            TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(holder.Env));
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.Equal(new Snapshot(false, false, false, false, false, false, false, false), seen);
        Assert.Equal(OneShot, Assert.Single(runner.Calls));
    }

    [Fact]
    public async Task Serve_NoStamp_RunsTheOneShotAtMostOnceForTheStart()
    {
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(holder!.Env));
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;

        run.Start();
        await run.WaitForPidFileAsync();
        await run.GetAsync("/healthz");

        Assert.Single(runner.Calls);
    }

    [Fact]
    public async Task Serve_StampCurrentAndEveryFactCurrent_MakesNoCoreCall()
    {
        var runner = FakeCoreRunner.Exiting(0);
        await using var run = new ServeRun(start: false, runner: runner);
        TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(run.Env));
        File.WriteAllText(FakeCoreRunner.PathsOf(run.Env).DaemonConfigPath, """{"jobsVersion":2}""");

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.Empty(runner.Calls);
    }

    [Theory]
    [InlineData(78)]
    [InlineData(1)]
    [InlineData(127)]
    [InlineData(3)]
    public async Task Serve_OneShotExitsNonZero_ReturnsThatExitPrintsNothingAndBindsNothing(int exit)
    {
        var runner = FakeCoreRunner.Exiting(exit);
        await using var run = new ServeRun(runner: runner);

        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(exit, result);
        Assert.Equal("", run.Stderr);
        Assert.Null(run.PidFileNow());
        PortIsFree(run.Port);
        Assert.Single(runner.Calls);
    }

    [Fact]
    public async Task Serve_OneShotExitsNonZero_CreatesNoKeyTokenIdOrDatabase()
    {
        await using var run = new ServeRun(runner: FakeCoreRunner.Exiting(78));

        await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        var seen = Observe(run.Env, run.Port);
        Assert.False(seen.OwnerToken || seen.DaemonId || seen.KeyFile || seen.Database || seen.PidFile);
    }

    [Fact]
    public async Task Serve_OneShotReturnsMinusOne_ReturnsOneAndNotNotNative()
    {
        await using var run = new ServeRun(runner: FakeCoreRunner.Exiting(-1));

        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, result);
        Assert.NotEqual(ExitCodes.NotNative, result);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_OneShotWritesAStampOfAnotherVersion_ExitsOneNamingBothVersionsAndDoesNotRunItAgain()
    {
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            TestStamp.Write(FakeCoreRunner.PathsOf(holder!.Env), "0.0.1-other", DaemonDb.SchemaVersion);
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;

        run.Start();
        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, result);
        Assert.Contains("dg daemon: ", run.Stderr, StringComparison.Ordinal);
        Assert.Contains("0.0.1-other", run.Stderr, StringComparison.Ordinal);
        Assert.Contains(DaemonBuild.PackageVersion, run.Stderr, StringComparison.Ordinal);
        Assert.Single(runner.Calls);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_OneShotLeavesNoStamp_ExitsOneWithALineThatNamesTheBinaryVersion()
    {
        var runner = FakeCoreRunner.Exiting(0);
        await using var run = new ServeRun(runner: runner);

        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, result);
        Assert.Contains("dg daemon: ", run.Stderr, StringComparison.Ordinal);
        Assert.Contains(DaemonBuild.PackageVersion, run.Stderr, StringComparison.Ordinal);
        Assert.Single(runner.Calls);
    }

    [Theory]
    [InlineData("99.0.0", 16)]
    [InlineData("9.13.0-newer", 16)]
    [InlineData("0.0.1", 15)]
    public async Task Serve_StampNamesAnotherVersionOrSchema_RunsTheOneShotAndTheStampIsWrittenAgain(string version, int schema)
    {
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(holder!.Env));
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;
        TestStamp.Write(FakeCoreRunner.PathsOf(run.Env), version, schema);

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.Equal(OneShot, Assert.Single(runner.Calls));
        Assert.Equal(PrestartStamp.Current, PrestartStamp.Read(PrestartStamp.PathFor(FakeCoreRunner.PathsOf(run.Env))));
    }

    [Fact]
    public async Task Serve_ConfigJsonThatIsNotValidJson_RunsTheOneShotOnceWarnsOnceAndServes()
    {
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(holder!.Env));
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;
        var paths = FakeCoreRunner.PathsOf(run.Env);
        TestStamp.WriteCurrent(paths);
        Directory.CreateDirectory(paths.DaemonDir);
        File.WriteAllText(paths.DaemonConfigPath, "{not json");

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.Single(runner.Calls);
        Assert.Single(run.Stderr.Split('\n', StringSplitOptions.RemoveEmptyEntries), line => line.Contains("jobsVersion", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Serve_DatabaseAtSeventeenWithAStamp_EndsWithTheForwardOnlyTextAndNoCoreCall()
    {
        var runner = FakeCoreRunner.Exiting(0);
        await using var run = new ServeRun(start: false, runner: runner);
        using var home = StoreHome.Over(run.Env);
        CreateDbAt(home, 17);
        TestStamp.WriteCurrent(home.Paths);
        File.WriteAllText(home.Paths.DaemonConfigPath, """{"jobsVersion":2}""");

        run.Start();
        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, result);
        Assert.Contains("dg daemon: " + ForwardOnlyVersionException.Format(17, 16), run.Stderr, StringComparison.Ordinal);
        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task Serve_DatabaseAtSeventeenWithNoStamp_ReturnsTheOneShotExitAndAddsNoLine()
    {
        var runner = FakeCoreRunner.Exiting(1);
        await using var run = new ServeRun(start: false, runner: runner);
        using var home = StoreHome.Over(run.Env);
        CreateDbAt(home, 17);

        run.Start();
        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, result);
        Assert.Equal("", run.Stderr);
        Assert.Single(runner.Calls);
    }

    [Fact]
    public async Task Serve_DatabaseBelowSixteen_RunsTheOneShotThenServesNatively()
    {
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            var paths = FakeCoreRunner.PathsOf(holder!.Env);
            File.Delete(paths.DbPath);
            using (var home = StoreHome.Over(holder.Env))
            using (StoreRig.Open(home)) { }
            Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
            TestStamp.WriteCurrent(paths);
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;
        using var home = StoreHome.Over(run.Env);
        CreateDbAt(home, 12);

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.Equal(OneShot, Assert.Single(runner.Calls));
        var status = await run.GetAsync("/status");
        Assert.Contains("\"userVersion\":16", status.Replace(" ", "", StringComparison.Ordinal), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_DatabaseStillBelowSixteenAfterAZeroExitOneShot_ExitsOneNamingTheVersionAndBindsNothing()
    {
        ServeRun? holder = null;
        var runner = new FakeCoreRunner(_ =>
        {
            TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(holder!.Env));
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;
        using var home = StoreHome.Over(run.Env);
        CreateDbAt(home, 12);

        run.Start();
        var result = await run.Exit.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(1, result);
        Assert.NotEqual(ExitCodes.NotNative, result);
        Assert.Contains("dg daemon: ", run.Stderr, StringComparison.Ordinal);
        Assert.Contains("12", run.Stderr, StringComparison.Ordinal);
        Assert.Single(runner.Calls);
        Assert.Null(run.PidFileNow());
        PortIsFree(run.Port);
    }

    [Fact]
    public async Task Serve_StillLiveDaemonOfAnotherStateDirectoryAfterTheOneShot_WarnsOnceAndServes()
    {
        using var rival = new StubHealthz("rival-instance");
        await using var run = new ServeRun(start: false, unfenced: true);
        TestStamp.WriteCurrent(FakeCoreRunner.PathsOf(run.Env));
        File.WriteAllText(FakeCoreRunner.PathsOf(run.Env).DaemonConfigPath, """{"jobsVersion":2}""");
        Directory.CreateDirectory(Path.GetDirectoryName(run.ActiveDaemonPath)!);
        File.WriteAllText(
            run.ActiveDaemonPath,
            $$"""{"pid":{{Environment.ProcessId}},"port":{{rival.Port}},"instanceId":"rival-instance","version":"1.0.0","home":null,"stateDir":"{{System.Text.Json.JsonEncodedText.Encode(Path.Combine(run.Root, "elsewhere"))}}"}"""
        );

        run.Start();
        await run.WaitForPidFileAsync();

        var expected = $"dg daemon: the daemon of {Path.Combine(run.Root, "elsewhere")} (pid {Environment.ProcessId}, port {rival.Port}) is still running, so two daemons run";
        int Occurrences() => run.Stderr.Split('\n').Count(line => line.TrimEnd('\r') == expected);
        var deadline = DateTime.UtcNow + Limit;
        while (Occurrences() == 0 && DateTime.UtcNow < deadline)
            await Task.Delay(20, TestContext.Current.CancellationToken);

        Assert.Equal(1, Occurrences());
    }

    [Fact]
    public async Task Serve_PeerStampsWhileTheNativeLockIsHeld_WaitsThenSkipsTheOneShot()
    {
        var runner = FakeCoreRunner.Exiting(0);
        await using var run = new ServeRun(start: false, runner: runner);
        var paths = FakeCoreRunner.PathsOf(run.Env);
        var lockPath = PrestartLock.PathFor(paths);
        Directory.CreateDirectory(Path.GetDirectoryName(lockPath)!);
        File.WriteAllText(lockPath, $"{Environment.ProcessId}::peer");

        run.Start();
        await Task.Delay(300, TestContext.Current.CancellationToken);
        Assert.Empty(runner.Calls);
        TestStamp.WriteCurrent(paths);
        File.WriteAllText(paths.DaemonConfigPath, """{"jobsVersion":2}""");
        File.Delete(lockPath);
        await run.WaitForPidFileAsync();

        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task Serve_OneShotRuns_HoldsTheNativeLockAndReleasesIt()
    {
        ServeRun? holder = null;
        var heldDuring = false;
        var runner = new FakeCoreRunner(_ =>
        {
            var paths = FakeCoreRunner.PathsOf(holder!.Env);
            heldDuring = File.Exists(PrestartLock.PathFor(paths));
            TestStamp.WriteCurrent(paths);
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.True(heldDuring);
        Assert.False(File.Exists(PrestartLock.PathFor(FakeCoreRunner.PathsOf(run.Env))));
    }

    [Fact]
    public async Task Serve_OneShotRuns_FindsNoFolderOrFileAtTheDaemonDirectoryOrTheLogDirectoryThatBlocksALegacyMove()
    {
        ServeRun? holder = null;
        (bool Daemon, bool Logs, string[] Entries)? seen = null;
        var runner = new FakeCoreRunner(_ =>
        {
            var paths = FakeCoreRunner.PathsOf(holder!.Env);
            seen = (
                Directory.Exists(paths.DaemonDir),
                Directory.Exists(paths.LogDir),
                Directory.Exists(paths.DaemonDir) ? Directory.GetFileSystemEntries(paths.DaemonDir) : []
            );
            TestStamp.WriteCurrent(paths);
            return 0;
        });
        await using var run = new ServeRun(start: false, runner: runner);
        holder = run;

        run.Start();
        await run.WaitForPidFileAsync();

        Assert.Equal((false, false, Array.Empty<string>()), seen);
    }
}
