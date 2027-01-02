namespace Dg.Daemon.Tests.Serve;

public sealed class CrashMarkTests
{
    private const int DeadPid = 4242;
    private static readonly string[] Notice = ["daemon", "__crash-notice"];

    private static string DaemonDir(ServeRun run) => FakeCoreRunner.PathsOf(run.Env).DaemonDir;

    private static string MarkOf(ServeRun run) => Path.Combine(DaemonDir(run), RunMark.FileName);

    private static (ServeRun Run, FakeCoreRunner Runner) Stamped()
    {
        var runner = FakeCoreRunner.Exiting(0);
        var run = new ServeRun(start: false, runner: runner);
        var paths = FakeCoreRunner.PathsOf(run.Env);
        TestStamp.WriteCurrent(paths);
        File.WriteAllText(paths.DaemonConfigPath, """{"jobsVersion":2}""");
        return (run, runner);
    }

    [Fact]
    public async Task Serve_TheLastDaemonLeftItsMark_AsksDgCoreForOneNotice()
    {
        var (run, runner) = Stamped();
        await using var _ = run;
        RunMark.Write(DaemonDir(run), DeadPid);

        run.Start();
        await run.WaitForPidFileAsync();
        await run.GetAsync("/healthz");
        for (var tries = 0; tries < 200 && runner.Calls.Count == 0; tries++)
            await Task.Delay(25, TestContext.Current.CancellationToken);

        Assert.Equal(Notice, Assert.Single(runner.Calls));
        Assert.True(File.Exists(Path.Combine(DaemonDir(run), RunMark.CrashFileName)));
    }

    [Theory]
    [InlineData("SIGTERM")]
    [InlineData("SIGINT")]
    public async Task Serve_AfterASignal_LeavesNoMarkAndTheNextStartAsksForNoNotice(string signal)
    {
        var (run, runner) = Stamped();
        await using var _ = run;
        run.Start();
        await run.WaitForPidFileAsync();
        Assert.True(File.Exists(MarkOf(run)));

        Assert.Equal(0, await run.SignalAndWaitAsync(signal));
        Assert.False(File.Exists(MarkOf(run)));
        run.Start();
        await run.WaitForPidFileAsync();
        Assert.Equal(0, await run.SignalAndWaitAsync(signal));

        Assert.Empty(runner.Calls);
    }

    [Fact]
    public void Write_MarkOfTheLastDaemon_IsMovedAndReplaced()
    {
        var dir = Directory.CreateTempSubdirectory("dg-run-mark-").FullName;
        try
        {
            Assert.False(RunMark.Write(dir, DeadPid));
            Assert.True(RunMark.Write(dir, Environment.ProcessId));

            Assert.Contains($"\"pid\":{DeadPid},\"bootId\":\"", File.ReadAllText(Path.Combine(dir, RunMark.CrashFileName)), StringComparison.Ordinal);
            Assert.Contains($"\"pid\":{Environment.ProcessId},", File.ReadAllText(Path.Combine(dir, RunMark.FileName)), StringComparison.Ordinal);
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Fact]
    public void Forget_AnotherPid_KeepsTheMark()
    {
        var dir = Directory.CreateTempSubdirectory("dg-run-mark-").FullName;
        try
        {
            RunMark.Write(dir, Environment.ProcessId);

            RunMark.Forget(dir, DeadPid);
            Assert.True(File.Exists(Path.Combine(dir, RunMark.FileName)));
            RunMark.Forget(dir, Environment.ProcessId);

            Assert.False(File.Exists(Path.Combine(dir, RunMark.FileName)));
        }
        finally
        {
            Directory.Delete(dir, recursive: true);
        }
    }

    [Theory]
    [InlineData("SIGTERM", true)]
    [InlineData("idle", true)]
    [InlineData(ShutdownRequested.HostFailed, false)]
    public void Reduce_ShutdownRequested_ForgetsTheRunOnlyWhenTheStopWasRequested(string signal, bool forgets)
    {
        var harness = new ReducerHarness(TestStates.Start());

        harness.Send(new ShutdownRequested(signal));

        Assert.Equal(forgets, harness.Effects.Any(effect => effect is ForgetRun));
    }
}
