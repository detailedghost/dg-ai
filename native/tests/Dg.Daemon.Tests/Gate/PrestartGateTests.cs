using Dg.Core.Abstractions;
using Dg.Core.Paths;
using Dg.Daemon.Errors;
using Dg.Daemon.Gate;
using Dg.Daemon.Tests.DgDb;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Gate;

public sealed class PrestartGateTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-prestart-gate-").FullName;
    private readonly Dictionary<string, string?> _env;
    private readonly DgPaths _paths;

    public PrestartGateTests()
    {
        var home = Path.Combine(_root, "home");
        Directory.CreateDirectory(home);
        _env = new Dictionary<string, string?>(StringComparer.Ordinal)
        {
            ["HOME"] = home,
            ["DG_HOME"] = Path.Combine(_root, "dg"),
            ["XDG_CONFIG_HOME"] = Path.Combine(home, ".config"),
            ["XDG_DATA_HOME"] = Path.Combine(home, ".local", "share"),
            ["XDG_STATE_HOME"] = Path.Combine(home, ".local", "state"),
            ["XDG_CACHE_HOME"] = Path.Combine(home, ".cache"),
            ["XDG_RUNTIME_DIR"] = Path.Combine(_root, "run"),
            ["DG_DB_MIGRATE"] = "0",
        };
        _paths = DgPaths.Resolve(new DgPathSeams(OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux, home, _root, _env)).GetOrThrow();
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private PrestartContext Context(ICoreRunner? runner, TimeProvider? time = null) =>
        new(_paths, _env, runner, time ?? TimeProvider.System) { ActiveDaemonPath = Path.Combine(_root, "active", "active-daemon.json") };

    private void WriteCurrentHome()
    {
        TestStamp.WriteCurrent(_paths);
        File.WriteAllText(_paths.DaemonConfigPath, """{"jobsVersion":2}""");
    }

    private void HoldLockAsLiveOwner()
    {
        var path = PrestartLock.PathFor(_paths);
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, $"{Environment.ProcessId}::held-by-a-test");
    }

    private static async Task<T> Drive<T>(Task<T> task, ManualTimeProvider time, Action? at14Seconds = null)
    {
        var advanced = TimeSpan.Zero;
        var step = TimeSpan.FromMilliseconds(50);
        while (!task.IsCompleted && advanced < TimeSpan.FromSeconds(60))
        {
            time.Advance(step);
            advanced += step;
            if (advanced == TimeSpan.FromSeconds(14))
                at14Seconds?.Invoke();
            await Task.Delay(1, TestContext.Current.CancellationToken);
        }
        return await task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
    }

    [Fact]
    public async Task RunAsync_EveryFactCurrent_ProceedsWithoutTakingTheLockOrCallingTheRunner()
    {
        WriteCurrentHome();
        var runner = FakeCoreRunner.Exiting(0);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Null(result.Exit);
        Assert.Empty(runner.Calls);
        Assert.False(File.Exists(PrestartLock.PathFor(_paths)));
    }

    [Fact]
    public async Task RunAsync_OneShotNeededAndNoRunner_StopsWithTheNotNativeExit()
    {
        var result = await PrestartGate.RunAsync(Context(runner: null), TestContext.Current.CancellationToken);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
    }

    [Theory]
    [InlineData(78, 78)]
    [InlineData(1, 1)]
    [InlineData(-1, 1)]
    [InlineData(256, 1)]
    public async Task RunAsync_OneShotFails_StopsWithTheMappedExitAndReleasesTheLock(int childExit, int expected)
    {
        var runner = FakeCoreRunner.Exiting(childExit);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Equal(expected, result.Exit);
        Assert.Equal([["daemon", "__prestart"]], runner.Calls);
        Assert.False(File.Exists(PrestartLock.PathFor(_paths)));
    }

    [Fact]
    public async Task RunAsync_LockTimesOutAndAPeerWroteACurrentHome_ProceedsWithoutRunningTheOneShot()
    {
        HoldLockAsLiveOwner();
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var runner = FakeCoreRunner.Exiting(0);
        var gate = PrestartGate.RunAsync(Context(runner, time), TestContext.Current.CancellationToken).AsTask();

        var result = await Drive(gate, time, at14Seconds: WriteCurrentHome);

        Assert.Null(result.Exit);
        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task RunAsync_LockTimesOutAndNothingChanged_ThrowsTheLockHeldTextWithExitOneAndNoOneShot()
    {
        HoldLockAsLiveOwner();
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var runner = FakeCoreRunner.Exiting(0);
        var gate = PrestartGate.RunAsync(Context(runner, time), TestContext.Current.CancellationToken).AsTask();

        var failure = await Assert.ThrowsAsync<DaemonCliException>(async () => await Drive(gate, time));

        Assert.Equal(DaemonExitCodes.GeneralFailure, failure.ExitCode);
        Assert.Equal(
            $"{PrestartLock.PathFor(_paths)} is held by pid {Environment.ProcessId}; wait for that install to finish or remove the file if it is not running",
            failure.Message
        );
        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task RunAsync_GateOnAndHomeNotLive_RunsTheOneShotOnACurrentHomeAndProceedsWhenItLeavesTheHomeNotLive()
    {
        _env["DG_DB_MIGRATE"] = "1";
        WriteCurrentHome();
        var runner = FakeCoreRunner.Exiting(0);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Null(result.Exit);
        Assert.Empty(result.Warnings);
        Assert.Equal([["daemon", "__prestart"]], runner.Calls);
    }

    [Fact]
    public async Task RunAsync_GateOnAndCredentialsLive_RunsNothing()
    {
        _env["DG_DB_MIGRATE"] = "1";
        WriteCurrentHome();
        DgDbFile.MakeLive(_paths.DgDbPath);
        var runner = FakeCoreRunner.Exiting(0);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Null(result.Exit);
        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task RunAsync_GateOffAndHomeNotLive_RunsNothing()
    {
        WriteCurrentHome();
        var runner = FakeCoreRunner.Exiting(0);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Null(result.Exit);
        Assert.Empty(runner.Calls);
        Assert.False(File.Exists(_paths.DgDbPath));
    }

    [Fact]
    public async Task RunAsync_GateOnAndLockTimesOutWhileTheHomeIsNotLive_StillThrowsBecauseThePeerMayBeMoving()
    {
        _env["DG_DB_MIGRATE"] = "1";
        HoldLockAsLiveOwner();
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var runner = FakeCoreRunner.Exiting(0);
        var gate = PrestartGate.RunAsync(Context(runner, time), TestContext.Current.CancellationToken).AsTask();

        await Assert.ThrowsAsync<DaemonCliException>(async () => await Drive(gate, time, at14Seconds: WriteCurrentHome));

        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task RunAsync_GateOnAndTheHomeIsLiveButTheOldFileIsNotFenced_RunsTheOneShotAgain()
    {
        _env["DG_DB_MIGRATE"] = "1";
        WriteCurrentHome();
        DgDbFile.MakeLive(_paths.DgDbPath);
        Directory.CreateDirectory(_paths.DaemonDir);
        using (var raw = RawDb.Create(_paths.CredentialsDbPath))
            RawDb.Run(raw, "PRAGMA user_version = 1");
        var runner = FakeCoreRunner.Exiting(0);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Null(result.Exit);
        Assert.Equal([["daemon", "__prestart"]], runner.Calls);
    }

    [Fact]
    public async Task RunAsync_GateOnAndTheHomeIsLiveAndTheOldFileIsFenced_RunsNothing()
    {
        _env["DG_DB_MIGRATE"] = "1";
        WriteCurrentHome();
        DgDbFile.MakeLive(_paths.DgDbPath);
        Directory.CreateDirectory(_paths.DaemonDir);
        using (var raw = RawDb.Create(_paths.CredentialsDbPath))
            RawDb.Run(raw, "PRAGMA user_version = 1001");
        var runner = FakeCoreRunner.Exiting(0);

        var result = await PrestartGate.RunAsync(Context(runner), TestContext.Current.CancellationToken);

        Assert.Null(result.Exit);
        Assert.Empty(runner.Calls);
    }

    [Fact]
    public async Task RunAsync_LockTimesOutAndOnlyTheStampIsCurrent_StillThrowsBecauseTheJobsConfigIsOld()
    {
        HoldLockAsLiveOwner();
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var gate = PrestartGate.RunAsync(Context(FakeCoreRunner.Exiting(0), time), TestContext.Current.CancellationToken).AsTask();

        await Assert.ThrowsAsync<DaemonCliException>(async () => await Drive(gate, time, at14Seconds: () => TestStamp.WriteCurrent(_paths)));
    }
}
