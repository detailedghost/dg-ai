using System.Diagnostics;
using Dg.Core.Paths;
using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

public sealed class LockClaimTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-lock-").FullName;
    private readonly List<string> _log = [];

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private DgPaths Paths() => PidTestPaths.In(_root);

    private string LockPath() => LockClaim.PathIn(Paths());

    private LockSeams Seams(
        Func<int, HolderVerdict>? verdict = null,
        Func<string, string, LinkResult>? link = null
    ) => new(verdict, link, _log.Add);

    private void WriteLock(string content, int ageSeconds = 0)
    {
        Directory.CreateDirectory(Paths().PhoneRoot);
        File.WriteAllText(LockPath(), content);
        File.SetLastWriteTimeUtc(LockPath(), DateTime.UtcNow.AddSeconds(-ageSeconds));
    }

    private static LinkResult CannotLink(string existing, string link) => LinkResult.Failed;

    private static LinkResult AlwaysExists(string existing, string link) => LinkResult.Exists;

    private static int ExitedChildPid()
    {
        using var child = Process.Start(new ProcessStartInfo("/bin/sh", ["-c", "exit 0"]))!;
        child.WaitForExit();
        return child.Id;
    }

    [Fact]
    public void Claim_NoLock_CreatesItHoldingThePidAndLeavesNoClaimFile()
    {
        var claimed = LockClaim.Claim(Paths(), 5150, Seams());

        Assert.True(claimed);
        Assert.Equal("5150", File.ReadAllText(LockPath()));
        Assert.Equal(
            ["listener.lock"],
            Directory.GetFiles(Paths().PhoneRoot).Select(Path.GetFileName)
        );
        Assert.Empty(_log);
    }

    [Fact]
    public void Claim_LockAlreadyHoldingThisPid_Succeeds()
    {
        WriteLock("5150\n");

        Assert.True(LockClaim.Claim(Paths(), 5150, Seams(_ => HolderVerdict.Foreign)));
        Assert.Empty(_log);
    }

    [Fact]
    public void Claim_SecondListener_ExitsAndLeavesTheFirstLockAlone()
    {
        Assert.True(LockClaim.Claim(Paths(), 1111, Seams()));

        var second = LockClaim.Claim(Paths(), 2222, Seams(_ => HolderVerdict.Ours));

        Assert.False(second);
        Assert.Equal("1111", File.ReadAllText(LockPath()));
        Assert.Equal(["phone: listener claim lost to 1111; pid 2222 is exiting"], _log);
    }

    [Fact]
    public void Claim_LockHeldByADeadPid_IsTakenOver()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell and ps");
        var dead = ExitedChildPid();
        WriteLock($"{dead}\n");

        var claimed = LockClaim.Claim(Paths(), 5150, Seams(LockHolder.Verdict));

        Assert.True(claimed);
        Assert.Equal("5150", File.ReadAllText(LockPath()));
        Assert.Contains(
            $"listener lock held by {dead} is not a live phone listener; taking over",
            _log[0]
        );
    }

    [Fact]
    public void Claim_LockHeldByAnUnrelatedLivePid_IsTakenOver()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell and ps");
        WriteLock($"{Environment.ProcessId}\n");
        Assert.Equal(HolderVerdict.Foreign, LockHolder.Verdict(Environment.ProcessId));

        var claimed = LockClaim.Claim(Paths(), 5150, Seams(LockHolder.Verdict));

        Assert.True(claimed);
        Assert.Equal("5150", File.ReadAllText(LockPath()));
        Assert.Contains("taking over", string.Concat(_log));
    }

    [Fact]
    public void Claim_LockHeldByAPhoneListener_IsLeftAndTheLossIsLogged()
    {
        WriteLock("4242\n");

        Assert.False(LockClaim.Claim(Paths(), 5150, Seams(_ => HolderVerdict.Ours)));

        Assert.Equal("4242\n", File.ReadAllText(LockPath()));
        Assert.Equal(["phone: listener claim lost to 4242; pid 5150 is exiting"], _log);
    }

    [Fact]
    public void Claim_FreshEmptyLock_IsHeldAndAnOldOneIsTakenOver()
    {
        WriteLock("");
        Assert.False(LockClaim.Claim(Paths(), 5150, Seams()));
        Assert.Equal("", File.ReadAllText(LockPath()));
        Assert.Equal(
            ["phone: listener claim lost to an unreadable lock; pid 5150 is exiting"],
            _log
        );

        File.SetLastWriteTimeUtc(LockPath(), DateTime.UtcNow.AddSeconds(-5));
        Assert.True(LockClaim.Claim(Paths(), 5150, Seams()));
        Assert.Equal("5150", File.ReadAllText(LockPath()));
        Assert.Contains("held by an empty file is not a live phone listener", _log[1]);
    }

    [Fact]
    public void Claim_GarbageLockOlderThanTheGrace_IsTakenOver()
    {
        WriteLock("not a pid", ageSeconds: 5);

        Assert.True(LockClaim.Claim(Paths(), 5150, Seams()));
        Assert.Contains("held by not a pid is not a live phone listener", _log[0]);
    }

    [Fact]
    public void Claim_HolderCommandLineCannotBeRead_KeepsTheLock()
    {
        WriteLock("4242\n");

        Assert.False(LockClaim.Claim(Paths(), 5150, Seams(_ => HolderVerdict.Unknown)));

        Assert.Equal("4242\n", File.ReadAllText(LockPath()));
        Assert.Equal(
            [
                "phone: listener claim lost; could not read the holder's command line; leaving its lock; pid 5150 is exiting",
            ],
            _log
        );
    }

    [Fact]
    public void Claim_LockFileThatCannotBeRead_NamesTheErrorCodeNotTheHoldersCommandLine()
    {
        Directory.CreateDirectory(LockPath());
        Directory.SetLastWriteTimeUtc(LockPath(), DateTime.UtcNow.AddSeconds(-5));

        Assert.False(LockClaim.Claim(Paths(), 5150, Seams()));

        Assert.Equal(
            [
                "phone: listener claim lost; could not read the lock file (EISDIR); leaving its lock; pid 5150 is exiting",
            ],
            _log
        );
    }

    [Fact]
    public void Claim_LockThatNeverExistsWhenInspected_IsTreatedAsStaleNotUnreadable()
    {
        var claimed = LockClaim.Claim(
            Paths(),
            5150,
            Seams(_ => HolderVerdict.Foreign, AlwaysExists)
        );

        Assert.False(claimed);
        Assert.Equal(["phone: listener claim lost; pid 5150 is exiting"], _log);
        Assert.False(File.Exists(LockPath()));
    }

    [Fact]
    public void Claim_LockDeletedBetweenTheLinkAndTheInspection_ClaimsOnTheNextAttempt()
    {
        WriteLock("4242\n", ageSeconds: 5);
        var calls = 0;

        var claimed = LockClaim.Claim(
            Paths(),
            5150,
            Seams(
                _ => HolderVerdict.Ours,
                (existing, link) =>
                {
                    if (calls++ > 0)
                        return LockHardLink.Create(existing, link);
                    File.Delete(link);
                    return LinkResult.Exists;
                }
            )
        );

        Assert.True(claimed);
        Assert.Equal(2, calls);
        Assert.Equal("5150", File.ReadAllText(LockPath()));
        Assert.Empty(_log);
    }

    [Fact]
    public void Claim_FilesystemThatCannotHardLink_FallsBackToAnExclusiveCreate()
    {
        var claimed = LockClaim.Claim(Paths(), 5150, Seams(_ => HolderVerdict.Foreign, CannotLink));

        Assert.True(claimed);
        Assert.Equal("5150", File.ReadAllText(LockPath()));
    }

    [Fact]
    public void Claim_LinkFailsAndAPhoneListenerHoldsTheLock_DoesNotThrow()
    {
        WriteLock("4242\n");

        var claimed = LockClaim.Claim(Paths(), 5150, Seams(_ => HolderVerdict.Ours, CannotLink));

        Assert.False(claimed);
        Assert.Equal("4242\n", File.ReadAllText(LockPath()));
        Assert.Equal(["phone: listener claim lost to 4242; pid 5150 is exiting"], _log);
    }

    [Fact]
    public async Task Claim_ManyListenersAtOnce_LetExactlyOneWin()
    {
        var verdict = Seams(_ => HolderVerdict.Ours);
        using var barrier = new Barrier(8);
        var pids = Enumerable.Range(0, 8).Select(i => 9000 + i).ToArray();

        var results = await Task.WhenAll(
            pids.Select(pid =>
                Task.Run(() =>
                {
                    barrier.SignalAndWait();
                    return LockClaim.Claim(Paths(), pid, verdict);
                })
            )
        );

        Assert.Single(results, won => won);
        var winner = int.Parse(File.ReadAllText(LockPath()));
        Assert.Equal(pids[Array.IndexOf(results, true)], winner);
        Assert.Equal(
            ["listener.lock"],
            Directory.GetFiles(Paths().PhoneRoot).Select(Path.GetFileName)
        );
    }

    [Fact]
    public void Release_OwnLock_RemovesItAndALosersCallLeavesTheWinnersAlone()
    {
        WriteLock("1111");

        LockClaim.Release(Paths(), 2222);
        Assert.True(File.Exists(LockPath()));

        LockClaim.Release(Paths(), 1111);
        Assert.False(File.Exists(LockPath()));
        LockClaim.Release(Paths(), 1111);
    }

    [Fact]
    public void DisplaceStale_StaleBytes_DeletesTheLockAndTheAsideCopy()
    {
        var path = LockPath();
        Directory.CreateDirectory(Paths().PhoneRoot);
        File.WriteAllText(path, "111\n");

        var outcome = LockClaim.DisplaceStale(path, "111\n", $"{path}.aside");

        Assert.Equal(DisplaceOutcome.Displaced, outcome);
        Assert.False(File.Exists(path));
        Assert.False(File.Exists($"{path}.aside"));
    }

    [Fact]
    public void DisplaceStale_BytesNoLongerStale_PutsTheLockBack()
    {
        var path = LockPath();
        Directory.CreateDirectory(Paths().PhoneRoot);
        File.WriteAllText(path, "222\n");

        var outcome = LockClaim.DisplaceStale(path, "111\n", $"{path}.aside");

        Assert.Equal(DisplaceOutcome.Restored, outcome);
        Assert.Equal("222\n", File.ReadAllText(path));
        Assert.False(File.Exists($"{path}.aside"));
    }

    [Fact]
    public void DisplaceStale_FilesystemThatCannotHardLink_RestoresWithARename()
    {
        var path = LockPath();
        Directory.CreateDirectory(Paths().PhoneRoot);
        File.WriteAllText(path, "222\n");

        var outcome = LockClaim.DisplaceStale(path, "111\n", $"{path}.aside", CannotLink);

        Assert.Equal(DisplaceOutcome.Restored, outcome);
        Assert.Equal("222\n", File.ReadAllText(path));
        Assert.False(File.Exists($"{path}.aside"));
    }

    [Fact]
    public void DisplaceStale_PutBackLandsOnAnOccupiedPath_KeepsTheThirdContendersLock()
    {
        var path = LockPath();
        var aside = $"{path}.aside";
        Directory.CreateDirectory(Paths().PhoneRoot);
        File.WriteAllText(path, "222\n");

        var outcome = LockClaim.DisplaceStale(path, "111\n", aside, (existing, link) =>
        {
            File.WriteAllText(link, "999\n");
            return LockHardLink.Create(existing, link);
        });

        Assert.Equal(DisplaceOutcome.Restored, outcome);
        Assert.Equal("999\n", File.ReadAllText(path));
        Assert.False(File.Exists(aside));
    }

    [Fact]
    public void DisplaceStale_MissingLock_IsMissed()
    {
        var path = LockPath();
        Directory.CreateDirectory(Paths().PhoneRoot);

        Assert.Equal(
            DisplaceOutcome.Missed,
            LockClaim.DisplaceStale(path, "111\n", $"{path}.aside")
        );
    }

    [Fact]
    public void HardLink_Create_LinksTheFileAndReportsAnOccupiedTarget()
    {
        var source = Path.Combine(_root, "source");
        var target = Path.Combine(_root, "target");
        File.WriteAllText(source, "pid");

        Assert.Equal(LinkResult.Created, LockHardLink.Create(source, target));
        Assert.Equal("pid", File.ReadAllText(target));
        File.WriteAllText(source, "changed");
        Assert.Equal("changed", File.ReadAllText(target));
        Assert.Equal(LinkResult.Exists, LockHardLink.Create(source, target));
        Assert.Equal(
            LinkResult.Failed,
            LockHardLink.Create(Path.Combine(_root, "missing"), Path.Combine(_root, "other"))
        );
    }
}
