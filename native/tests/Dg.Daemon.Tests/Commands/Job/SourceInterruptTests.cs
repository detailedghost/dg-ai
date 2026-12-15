using System.Runtime.InteropServices;
using Dg.Daemon.Commands.Job;

namespace Dg.Daemon.Tests.Commands.Job;

public sealed class SourceInterruptTests
{
    private sealed class FakeChild(List<string> log, string name, bool exitsOnKill) : IChildHandle
    {
        private readonly TaskCompletionSource _exited = new(TaskCreationOptions.RunContinuationsAsynchronously);

        public Task Exited => _exited.Task;

        public int Kills { get; private set; }

        public void Kill()
        {
            Kills++;
            log.Add($"kill {name}");
            if (exitsOnKill)
                _exited.TrySetResult();
        }
    }

    private static Func<IReadOnlyList<string>> Undo(List<string> log) =>
        () =>
        {
            log.Add("undo");
            return [];
        };

    [Theory]
    [InlineData(PosixSignal.SIGINT, 130)]
    [InlineData(PosixSignal.SIGTERM, 143)]
    [InlineData(PosixSignal.SIGHUP, 129)]
    public void ExitCodeOf_Signal_GivesTheBunExitCode(PosixSignal signal, int expected) =>
        Assert.Equal(expected, SourceInterrupt.ExitCodeOf(signal));

    [Fact]
    public void ChildExitWait_IsTwoThousandMilliseconds() =>
        Assert.Equal(TimeSpan.FromMilliseconds(2000), SourceInterrupt.ChildExitWait);

    [Fact]
    public async Task OnSignalAsync_LiveChildren_KillsEachThenRunsTheUndoListThenGivesTheExitCode()
    {
        var log = new List<string>();
        var first = new FakeChild(log, "a", exitsOnKill: true);
        var second = new FakeChild(log, "b", exitsOnKill: true);
        var gate = new SourceInterrupt(() => [first, second], Undo(log), (_, _) => Task.Delay(Timeout.Infinite, TestContext.Current.CancellationToken));

        var code = await gate.OnSignalAsync(PosixSignal.SIGTERM);

        Assert.Equal(143, code?.Code);
        Assert.Empty(code!.Failures);
        Assert.Equal(["kill a", "kill b", "undo"], log);
    }

    [Fact]
    public async Task OnSignalAsync_ChildThatNeverExits_WaitsOnlyTheChildExitWaitThenUndoes()
    {
        var log = new List<string>();
        var stuck = new FakeChild(log, "stuck", exitsOnKill: false);
        var waits = new List<TimeSpan>();
        var gate = new SourceInterrupt(
            () => [stuck],
            Undo(log),
            (wait, _) =>
            {
                waits.Add(wait);
                return Task.CompletedTask;
            }
        );

        var code = await gate.OnSignalAsync(PosixSignal.SIGINT);

        Assert.Equal(130, code?.Code);
        Assert.Equal([TimeSpan.FromMilliseconds(2000)], waits);
        Assert.Equal(["kill stuck", "undo"], log);
    }

    [Fact]
    public async Task OnSignalAsync_SecondSignal_ChangesNothing()
    {
        var log = new List<string>();
        var child = new FakeChild(log, "a", exitsOnKill: true);
        var gate = new SourceInterrupt(() => [child], Undo(log), (_, _) => Task.CompletedTask);

        var first = await gate.OnSignalAsync(PosixSignal.SIGINT);
        var second = await gate.OnSignalAsync(PosixSignal.SIGTERM);

        Assert.Equal(130, first?.Code);
        Assert.Null(second);
        Assert.Equal(1, child.Kills);
        Assert.Single(log, "undo");
    }

    [Fact]
    public async Task OnSignalAsync_NoLiveChild_UndoesAtOnceWithNoWait()
    {
        var log = new List<string>();
        var waited = false;
        var gate = new SourceInterrupt(() => [], Undo(log), (_, _) =>
        {
            waited = true;
            return Task.CompletedTask;
        });

        Assert.Equal(129, (await gate.OnSignalAsync(PosixSignal.SIGHUP))?.Code);
        Assert.Equal(["undo"], log);
        Assert.False(waited);
    }

    [Fact]
    public async Task OnSignalAsync_UndoWithFailedSteps_GivesTheExitCodeAndEachFailure()
    {
        var gate = new SourceInterrupt(() => [], () => ["EACCES: permission denied, rmdir '/x'"], (_, _) => Task.CompletedTask);

        var stopped = await gate.OnSignalAsync(PosixSignal.SIGINT);

        Assert.Equal(130, stopped?.Code);
        Assert.Equal(["EACCES: permission denied, rmdir '/x'"], stopped!.Failures);
    }

    [Fact]
    public async Task OnSignalAsync_UndoThatThrows_TurnsTheErrorIntoAFailureInsteadOfHidingIt()
    {
        var gate = new SourceInterrupt(() => [], () => throw new IOException("disk gone"), (_, _) => Task.CompletedTask);

        var stopped = await gate.OnSignalAsync(PosixSignal.SIGTERM);

        Assert.Equal(143, stopped?.Code);
        Assert.Equal(["disk gone"], stopped!.Failures);
    }

    [Fact]
    public void SupportedSignals_OnPosix_HoldIntTermAndHup_AndOnWindowsNoHup()
    {
        Assert.Equal([PosixSignal.SIGINT, PosixSignal.SIGTERM, PosixSignal.SIGHUP], SourceInterrupt.SignalsFor("linux"));
        Assert.Equal([PosixSignal.SIGINT, PosixSignal.SIGTERM, PosixSignal.SIGHUP], SourceInterrupt.SignalsFor("darwin"));
        Assert.Equal([PosixSignal.SIGINT, PosixSignal.SIGTERM], SourceInterrupt.SignalsFor("win32"));
    }
}

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class InterruptScopeTests
{
    private static string ExpectedLine(SourceRig rig, string failure) =>
        $"job add: interrupted; the rollback also failed: {failure} — check {rig.Lifecycle.Paths.DaemonConfigPath} and {rig.Lifecycle.Paths.JobSourcesPath}\n";

    [Theory]
    [InlineData(PosixSignal.SIGINT, 130)]
    [InlineData(PosixSignal.SIGTERM, 143)]
    [InlineData(PosixSignal.SIGHUP, 129)]
    public async Task Signal_UndoListHoldingARestoreFileOnADirectory_WritesTheRollbackFailureLineAndExitsWithTheSignalCode(PosixSignal signal, int code)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        using var rig = new SourceRig { ThrowOnExit = false };
        var folder = Directory.CreateDirectory(Path.Combine(rig.DgHome, "not-a-file")).FullName;
        var undo = new UndoList();
        undo.Add(new RestoreFile(folder, [1, 2, 3]));
        using var scope = new InterruptScope(rig.Host, SourceKit.AddPrefix, undo, () => "");

        await rig.Signals.RaiseAsync(signal);

        Assert.Equal([code], rig.Exits);
        Assert.Equal(ExpectedLine(rig, $"EISDIR: illegal operation on a directory, open '{folder}'"), rig.Stderr);
        Assert.True(scope.Exited.IsCompleted);
    }

    [Fact]
    public async Task Signal_UndoThatThrows_WritesTheSameRollbackFailureLine()
    {
        using var rig = new SourceRig { ThrowOnExit = false };
        using var scope = new InterruptScope(rig.Host, SourceKit.AddPrefix, (Func<IReadOnlyList<string>>)(() => throw new IOException("disk gone")), () => "");

        await rig.Signals.RaiseAsync(PosixSignal.SIGINT);

        Assert.Equal([130], rig.Exits);
        Assert.Equal(ExpectedLine(rig, "disk gone"), rig.Stderr);
    }

    [Fact]
    public async Task Signal_SecondSignalAfterAFailedRollback_PrintsNothingAndChangesNothing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");
        using var rig = new SourceRig { ThrowOnExit = false };
        var folder = Directory.CreateDirectory(Path.Combine(rig.DgHome, "not-a-file")).FullName;
        var undo = new UndoList();
        undo.Add(new RestoreFile(folder, [1]));
        using var scope = new InterruptScope(rig.Host, SourceKit.AddPrefix, undo, () => "");
        await rig.Signals.RaiseAsync(PosixSignal.SIGINT);
        var stderr = rig.Stderr;
        var stdout = rig.Stdout;

        await rig.Signals.RaiseAsync(PosixSignal.SIGTERM);
        await rig.Signals.RaiseAsync(PosixSignal.SIGHUP);

        Assert.Equal([130], rig.Exits);
        Assert.Equal(stderr, rig.Stderr);
        Assert.Equal(stdout, rig.Stdout);
        Assert.True(Directory.Exists(folder));
        Assert.Empty(Directory.GetFileSystemEntries(folder));
    }
}
