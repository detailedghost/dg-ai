#pragma warning disable xUnit1051
using System.Text.RegularExpressions;
using Dg.Core.Files;

namespace Dg.Core.Tests.Files;

public sealed class InstallLockTests : IDisposable
{
    private readonly string _root = Path.Combine(Directory.CreateTempSubdirectory("dg-install-lock-").FullName, "root");

    private string LockPath => Path.Combine(_root, ".install.lock");

    public void Dispose() => Directory.Delete(Path.GetDirectoryName(_root)!, recursive: true);

    private static InstallLockOptions Quick(int tries = 3) => new() { Tries = tries, Wait = TimeSpan.FromMilliseconds(5) };

    private static ValueTask<int> Body() => ValueTask.FromResult(7);

    private void PlantLock(string body, DateTime? written = null)
    {
        Directory.CreateDirectory(_root);
        File.WriteAllText(LockPath, body);
        if (written is { } at)
            File.SetLastWriteTimeUtc(LockPath, at);
    }

    private static int DeadPid()
    {
        using var child = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("true") { UseShellExecute = false })!;
        child.WaitForExit();
        return child.Id;
    }

    [Fact]
    public void Options_Defaults_AreFortyTriesFiftyMillisecondsAndTheInstallLockName()
    {
        var options = new InstallLockOptions();

        Assert.Equal(40, options.Tries);
        Assert.Equal(TimeSpan.FromMilliseconds(50), options.Wait);
        Assert.Equal(".install.lock", options.FileName);
    }

    [Fact]
    public async Task WithAsync_FreeRoot_RunsTheBodyAndRemovesTheLockFile()
    {
        var result = await InstallLock.WithAsync(_root, Body);

        Assert.Equal(7, result);
        Assert.False(File.Exists(LockPath));
    }

    [Fact]
    public async Task WithAsync_WhileHeld_LockFileHoldsPidProcStartAndUuidSeparatedByColons()
    {
        string? body = null;

        await InstallLock.WithAsync(_root, () =>
        {
            body = File.ReadAllText(LockPath);
            return Body();
        });

        Assert.Matches(new Regex($@"^{Environment.ProcessId}:\d*:[0-9a-fA-F-]{{36}}$"), body!);
    }

    [Fact]
    public async Task WithAsync_CustomFileName_LocksThatFileAndNotTheInstallLock()
    {
        var seen = new List<string>();

        await InstallLock.WithAsync(
            _root,
            () =>
            {
                seen.AddRange(Directory.GetFiles(_root).Select(Path.GetFileName)!);
                return Body();
            },
            new InstallLockOptions { FileName = "native-prestart.lock" }
        );

        Assert.Equal(["native-prestart.lock"], seen);
    }

    [Fact]
    public async Task WithAsync_OwnerAlive_ThrowsHeldAfterTheTriesAndLeavesTheLock()
    {
        var owner = $"{Environment.ProcessId}::held-by-a-test";
        PlantLock(owner);

        var failure = await Assert.ThrowsAsync<InstallLockHeldException>(async () => await InstallLock.WithAsync(_root, Body, Quick()));

        Assert.Equal(
            $"{LockPath} is held by pid {Environment.ProcessId}; wait for that install to finish or remove the file if it is not running",
            failure.Message
        );
        Assert.Equal(owner, File.ReadAllText(LockPath));
    }

    [Fact]
    public async Task WithAsync_OwnerAliveForALongTime_StaysHeldHoweverOldTheFileIs()
    {
        PlantLock($"{Environment.ProcessId}::old", DateTime.UtcNow.AddDays(-30));

        await Assert.ThrowsAsync<InstallLockHeldException>(async () => await InstallLock.WithAsync(_root, Body, Quick()));
    }

    [Fact]
    public async Task WithAsync_OwnerDead_ReclaimsTheLock()
    {
        PlantLock($"{DeadPid()}::dead-owner");

        Assert.Equal(7, await InstallLock.WithAsync(_root, Body, Quick()));
        Assert.False(File.Exists(LockPath));
    }

    [Fact]
    public async Task WithAsync_PidReusedWithAnotherStartTime_ReclaimsTheLock()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the start time field comes from /proc");
        PlantLock($"{Environment.ProcessId}:1:reused-pid");

        Assert.Equal(7, await InstallLock.WithAsync(_root, Body, Quick()));
    }

    [Fact]
    public async Task WithAsync_EmptyLockNewerThanTwoSeconds_IsHeld()
    {
        PlantLock("", DateTime.UtcNow);

        await Assert.ThrowsAsync<InstallLockHeldException>(async () => await InstallLock.WithAsync(_root, Body, Quick()));
    }

    [Fact]
    public async Task WithAsync_EmptyLockOlderThanTwoSeconds_IsStale()
    {
        PlantLock("", DateTime.UtcNow.AddSeconds(-10));

        Assert.Equal(7, await InstallLock.WithAsync(_root, Body, Quick()));
    }

    [Fact]
    public async Task WithAsync_OwnerReleasesWhileWaiting_AcquiresAfterTheRelease()
    {
        PlantLock($"{Environment.ProcessId}::released-soon");
        var release = Task.Run(async () =>
        {
            await Task.Delay(100);
            File.Delete(LockPath);
        });

        var result = await InstallLock.WithAsync(_root, Body, new InstallLockOptions { Tries = 100, Wait = TimeSpan.FromMilliseconds(10) });
        await release;

        Assert.Equal(7, result);
    }

    [Fact]
    public async Task WithAsync_LockReplacedInsideTheBody_LeavesTheOtherOwnersFile()
    {
        await InstallLock.WithAsync(_root, () =>
        {
            File.WriteAllText(LockPath, $"{Environment.ProcessId}::someone-else");
            return Body();
        });

        Assert.Equal($"{Environment.ProcessId}::someone-else", File.ReadAllText(LockPath));
    }

    [Fact]
    public async Task WithAsync_BodyThrows_ReleasesTheLockAndRethrows()
    {
        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await InstallLock.WithAsync<int>(_root, () => throw new InvalidOperationException("body failed"))
        );

        Assert.False(File.Exists(LockPath));
    }

    [Fact]
    public async Task WithAsync_ManyCallers_RunTheirBodiesOneAtATime()
    {
        var inside = 0;
        var overlapped = false;

        await Task.WhenAll(
            Enumerable
                .Range(0, 8)
                .Select(_ =>
                    Task.Run(async () =>
                        await InstallLock.WithAsync(
                            _root,
                            async () =>
                            {
                                if (Interlocked.Increment(ref inside) > 1)
                                    overlapped = true;
                                await Task.Delay(10);
                                Interlocked.Decrement(ref inside);
                                return 0;
                            },
                            new InstallLockOptions { Tries = 400, Wait = TimeSpan.FromMilliseconds(5) }
                        )
                    )
                )
        );

        Assert.False(overlapped);
    }

    [Theory]
    [InlineData("garbage")]
    [InlineData("1::pid-one-is-never-an-owner")]
    [InlineData("0:1:zero")]
    [InlineData("-5::negative")]
    public async Task WithAsync_FreshTokenWithNoUsableOwnerPid_IsHeldWithTheTextThatNamesNoPid(string body)
    {
        PlantLock(body, DateTime.UtcNow);

        var failure = await Assert.ThrowsAsync<InstallLockHeldException>(async () => await InstallLock.WithAsync(_root, Body, Quick()));

        Assert.Equal(
            $"{LockPath} is held; wait for that install to finish or remove the file if it is not running",
            failure.Message
        );
        Assert.Equal(body, File.ReadAllText(LockPath));
    }

    [Theory]
    [InlineData("garbage")]
    [InlineData("1::pid-one-is-never-an-owner")]
    public async Task WithAsync_OldTokenWithNoUsableOwnerPid_IsStale(string body)
    {
        PlantLock(body, DateTime.UtcNow.AddSeconds(-10));

        Assert.Equal(7, await InstallLock.WithAsync(_root, Body, Quick()));
        Assert.False(File.Exists(LockPath));
    }

    [Fact]
    public async Task WithAsync_OwnerAliveWithItsRealStartTime_IsHeld()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the start time field comes from /proc");
        var start = Dg.Core.Process.PidProbe.StartTime(Environment.ProcessId);
        Assert.NotNull(start);
        PlantLock($"{Environment.ProcessId}:{start}:real-start", DateTime.UtcNow.AddDays(-1));

        var failure = await Assert.ThrowsAsync<InstallLockHeldException>(async () => await InstallLock.WithAsync(_root, Body, Quick()));

        Assert.Contains($"held by pid {Environment.ProcessId};", failure.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task WithAsync_OwnerAliveWithAnEmptyStartTimeField_IsHeld()
    {
        PlantLock($"{Environment.ProcessId}::no-start-time", DateTime.UtcNow.AddDays(-1));

        await Assert.ThrowsAsync<InstallLockHeldException>(async () => await InstallLock.WithAsync(_root, Body, Quick()));
    }

    [Fact]
    public void WrittenUtc_MissingFile_ThrowsInsteadOfReportingAnAncientStamp()
    {
        Directory.CreateDirectory(_root);

        Assert.Throws<FileNotFoundException>(() => InstallLock.WrittenUtc(LockPath));
    }

    [Fact]
    public void WrittenUtc_ExistingFile_ReturnsItsWriteTime()
    {
        PlantLock("1", new DateTime(2020, 1, 2, 3, 4, 5, DateTimeKind.Utc));

        Assert.Equal(new DateTime(2020, 1, 2, 3, 4, 5, DateTimeKind.Utc), InstallLock.WrittenUtc(LockPath));
    }

    [Fact]
    public async Task WithAsync_StaleReclaim_LeavesNoReclaimGuardFile()
    {
        PlantLock($"{DeadPid()}::dead-owner");

        await InstallLock.WithAsync(_root, Body, Quick());

        Assert.Equal([], Directory.GetFileSystemEntries(_root));
    }

    [Fact]
    public async Task WithAsync_GivesUpAfterExactlyTheConfiguredTries()
    {
        PlantLock($"{Environment.ProcessId}::held");
        var time = new CountingTime();

        await Assert.ThrowsAsync<InstallLockHeldException>(async () =>
            await InstallLock.WithAsync(_root, Body, new InstallLockOptions { Tries = 4, Wait = TimeSpan.FromMilliseconds(1), Time = time })
        );

        Assert.Equal(4, time.Timers);
    }

    private sealed class CountingTime : TimeProvider
    {
        public int Timers { get; private set; }

        public override ITimer CreateTimer(TimerCallback callback, object? state, TimeSpan dueTime, TimeSpan period)
        {
            Timers++;
            return base.CreateTimer(callback, state, TimeSpan.Zero, period);
        }
    }

    [Fact]
    public async Task WithAsync_CanceledToken_ThrowsCanceledAndLeavesNoLock()
    {
        using var canceled = new CancellationTokenSource();
        await canceled.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(async () => await InstallLock.WithAsync(_root, Body, Quick(), canceled.Token));

        Assert.False(File.Exists(LockPath));
    }

    [Fact]
    public void With_OwnerAlive_ThrowsHeldAndOwnerDead_RunsTheBody()
    {
        PlantLock($"{Environment.ProcessId}::held");
        Assert.Throws<InstallLockHeldException>(() => InstallLock.With(_root, () => 7, Quick()));
        File.WriteAllText(LockPath, $"{DeadPid()}::dead");

        Assert.Equal(7, InstallLock.With(_root, () => 7, Quick()));
        Assert.False(File.Exists(LockPath));
    }
}
