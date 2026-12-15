using Dg.Core.Files;
using Dg.Core.Paths;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Gate;

public sealed class PrestartLockTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-prestart-lock-").FullName;
    private readonly DgPaths _paths;

    public PrestartLockTests()
    {
        var env = new Dictionary<string, string?> { ["DG_HOME"] = Path.Combine(_root, "dg"), ["HOME"] = Path.Combine(_root, "home") };
        _paths = DgPaths.Resolve(new DgPathSeams(OperatingSystem.IsWindows() ? DgPlatform.Windows : DgPlatform.Linux, Path.Combine(_root, "home"), _root, env)).GetOrThrow();
    }

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static void HoldAsLiveOwner(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        File.WriteAllText(path, $"{Environment.ProcessId}::held-by-a-test");
    }

    [Fact]
    public void Timeout_IsTheStartupTimeoutOfFifteenThousandMilliseconds()
    {
        Assert.Equal(TimeSpan.FromMilliseconds(15_000), PrestartLock.Timeout);
    }

    [Fact]
    public async Task WithAsync_FreshHome_CreatesTheStateDirectoryAtMode0700()
    {
        if (OperatingSystem.IsWindows())
            return;
        Assert.False(Directory.Exists(_paths.StateDir));

        await PrestartLock.WithAsync(_paths, () => ValueTask.FromResult(0), TimeProvider.System, TestContext.Current.CancellationToken);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(_paths.StateDir));
    }

    [Fact]
    public async Task WithAsync_ExistingStateDirectory_KeepsItsMode()
    {
        if (OperatingSystem.IsWindows())
            return;
        Directory.CreateDirectory(_paths.StateDir);
        File.SetUnixFileMode(_paths.StateDir, (UnixFileMode)0b111_101_101);

        await PrestartLock.WithAsync(_paths, () => ValueTask.FromResult(0), TimeProvider.System, TestContext.Current.CancellationToken);

        Assert.Equal((UnixFileMode)0b111_101_101, File.GetUnixFileMode(_paths.StateDir));
    }

    [Fact]
    public void PathFor_IsANativeLockFileThatNoBunCodeTakes()
    {
        var path = PrestartLock.PathFor(_paths);

        Assert.Equal("native-prestart.lock", Path.GetFileName(path));
        Assert.NotEqual(".install.lock", Path.GetFileName(path));
    }

    [Fact]
    public async Task WithAsync_FreeLock_HoldsTheLockFileOnlyWhileTheBodyRuns()
    {
        var lockPath = PrestartLock.PathFor(_paths);
        var heldInside = false;

        var result = await PrestartLock.WithAsync(
            _paths,
            () =>
            {
                heldInside = File.Exists(lockPath);
                return ValueTask.FromResult(5);
            },
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Equal(5, result);
        Assert.True(heldInside);
        Assert.False(File.Exists(lockPath));
    }

    [Fact]
    public async Task WithAsync_HeldByALiveOwner_WaitsUntilTheReleaseWithoutSleepingFifteenSeconds()
    {
        var lockPath = PrestartLock.PathFor(_paths);
        HoldAsLiveOwner(lockPath);
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var ran = false;
        var waiting = PrestartLock
            .WithAsync(_paths, () => { ran = true; return ValueTask.FromResult(0); }, time, TestContext.Current.CancellationToken)
            .AsTask();

        for (var step = 0; step < 20; step++)
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            await Task.Delay(1, TestContext.Current.CancellationToken);
        }
        Assert.False(ran);
        File.Delete(lockPath);
        for (var step = 0; step < 20 && !waiting.IsCompleted; step++)
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            await Task.Delay(5, TestContext.Current.CancellationToken);
        }
        await waiting.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.True(ran);
    }

    [Fact]
    public async Task WithAsync_HeldLongerThanTheTimeout_ThrowsHeldAndNotBefore()
    {
        var lockPath = PrestartLock.PathFor(_paths);
        HoldAsLiveOwner(lockPath);
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var waiting = PrestartLock
            .WithAsync(_paths, () => ValueTask.FromResult(0), time, TestContext.Current.CancellationToken)
            .AsTask();
        var advanced = TimeSpan.Zero;

        while (advanced < TimeSpan.FromMilliseconds(14_000))
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            advanced += TimeSpan.FromMilliseconds(50);
            await Task.Delay(1, TestContext.Current.CancellationToken);
        }
        Assert.False(waiting.IsCompleted);
        while (!waiting.IsCompleted && advanced < TimeSpan.FromSeconds(30))
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            advanced += TimeSpan.FromMilliseconds(50);
            await Task.Delay(1, TestContext.Current.CancellationToken);
        }

        await Assert.ThrowsAsync<InstallLockHeldException>(async () => await waiting);
        Assert.InRange(advanced.TotalMilliseconds, 14_950, 30_000);
    }

    [Fact]
    public async Task WithAsync_TheLockFileIsNotTheInstallLockOfTheSameDirectory()
    {
        var lockPath = PrestartLock.PathFor(_paths);
        var directory = Path.GetDirectoryName(lockPath)!;
        Directory.CreateDirectory(directory);

        var reached = await PrestartLock.WithAsync(
            _paths,
            async () =>
                await InstallLock.WithAsync(directory, () => ValueTask.FromResult(true), new InstallLockOptions { Tries = 2, Wait = TimeSpan.FromMilliseconds(5) }),
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.True(reached);
    }
}
