#pragma warning disable xUnit1051
using System.Text.Json;
using Dg.Core.Files;
using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Serve;

public sealed class ActiveDaemonServeTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private static async Task<ActiveDaemonRecord> WaitForRecordAsync(ServeRun run, Func<ActiveDaemonRecord, bool>? accept = null)
    {
        using var cts = new CancellationTokenSource(Limit);
        while (true)
        {
            if (File.Exists(run.ActiveDaemonPath) && ActiveDaemonFile.Read(run.ActiveDaemonPath) is { } record && (accept?.Invoke(record) ?? true))
                return record;
            if (run.Exit.IsCompleted)
                throw new InvalidOperationException($"serve exited {await run.Exit}: {run.Stderr}");
            await Task.Delay(25, cts.Token);
        }
    }

    private static void StampHome(ServeRun run)
    {
        var paths = FakeCoreRunner.PathsOf(run.Env);
        TestStamp.WriteCurrent(paths);
        File.WriteAllText(paths.DaemonConfigPath, """{"jobsVersion":2}""");
    }

    [Fact]
    public async Task Serve_Started_WritesTheRecordWithEveryFieldAtMode0600()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        Assert.StartsWith(run.Root, run.ActiveDaemonPath, StringComparison.Ordinal);

        run.Start();
        var handle = await run.WaitForPidFileAsync();
        var record = await WaitForRecordAsync(run);

        var paths = FakeCoreRunner.PathsOf(run.Env);
        Assert.Equal(new ActiveDaemonRecord(Environment.ProcessId, run.Port, handle.InstanceId, run.Env["DG_HOME"], paths.StateDir, DaemonBuild.PackageVersion), record);
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(run.ActiveDaemonPath));
        Assert.Empty(Directory.GetFiles(Path.GetDirectoryName(run.ActiveDaemonPath)!, "*.tmp"));
    }

    [Fact]
    public async Task Serve_RecordDirectoryLockedByAnotherOwner_StillAnswersRequestsAndShutsDownWhileTheWriteWaits()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        var release = new TaskCompletionSource();
        var held = new TaskCompletionSource();
        var holder = InstallLock.WithAsync(
            Path.GetDirectoryName(run.ActiveDaemonPath)!,
            async () =>
            {
                held.SetResult();
                await release.Task;
                return 0;
            }
        );
        await held.Task;
        try
        {
            run.Start();
            await run.WaitForPidFileAsync();

            using var health = JsonDocument.Parse(await run.GetAsync("/healthz"));
            var exit = await run.SignalAndWaitAsync();

            Assert.Equal("dg-daemon", health.RootElement.GetProperty("daemon").GetString());
            Assert.Equal(0, exit);
            Assert.False(File.Exists(run.ActiveDaemonPath));
        }
        finally
        {
            release.SetResult();
            await holder;
        }
    }

    [Fact]
    public async Task Serve_Started_WritesTheRecordOnlyAfterThePidFile()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        var order = new List<string>();
        using var stop = new CancellationTokenSource(Limit);

        run.Start();
        while (!stop.IsCancellationRequested)
        {
            var pid = run.PidFileNow() is not null;
            var record = File.Exists(run.ActiveDaemonPath);
            if (record && !pid)
                order.Add("record-before-pid");
            if (record)
                break;
            await Task.Delay(1, stop.Token);
        }

        Assert.Empty(order);
        Assert.True(File.Exists(run.ActiveDaemonPath));
    }

    [Fact]
    public async Task Serve_Shutdown_RemovesTheRecordThatNamesItsOwnPidAndInstance()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        run.Start();
        await run.WaitForPidFileAsync();
        await WaitForRecordAsync(run);

        var exit = await run.SignalAndWaitAsync();

        Assert.Equal(0, exit);
        Assert.False(File.Exists(run.ActiveDaemonPath));
    }

    [Fact]
    public async Task Serve_Shutdown_KeepsARecordThatNamesAnotherInstance()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        run.Start();
        var handle = await run.WaitForPidFileAsync();
        await WaitForRecordAsync(run, record => record.InstanceId == handle.InstanceId);
        var foreign = new ActiveDaemonRecord(Environment.ProcessId, 1, "someone-else", null, Path.Combine(run.Root, "elsewhere"), "0.0.0");
        File.WriteAllText(
            run.ActiveDaemonPath,
            $$"""{"pid":{{foreign.Pid}},"port":1,"instanceId":"someone-else","version":"0.0.0","home":null,"stateDir":"{{JsonEncodedText.Encode(foreign.StateDir)}}"}"""
        );

        await run.SignalAndWaitAsync();

        Assert.Equal(foreign, ActiveDaemonFile.Read(run.ActiveDaemonPath));
    }

    [Fact]
    public async Task Serve_Shutdown_KeepsARecordThatNamesAnotherPidWithTheSameInstance()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        run.Start();
        var handle = await run.WaitForPidFileAsync();
        await WaitForRecordAsync(run, record => record.InstanceId == handle.InstanceId);
        var otherPid = Environment.ProcessId + 100_000;
        File.WriteAllText(
            run.ActiveDaemonPath,
            $$"""{"pid":{{otherPid}},"port":{{run.Port}},"instanceId":"{{handle.InstanceId}}","version":"0.0.0","home":null,"stateDir":"/s"}"""
        );

        await run.SignalAndWaitAsync();

        Assert.Equal(otherPid, ActiveDaemonFile.Read(run.ActiveDaemonPath)!.Pid);
    }

    [Fact]
    public async Task Serve_PathFenceSet_NeitherReadsNorWritesTheRecord()
    {
        using var rival = new StubHealthz("rival-instance");
        var runner = FakeCoreRunner.Exiting(0);
        await using var run = new ServeRun(start: false, runner: runner);
        StampHome(run);
        Directory.CreateDirectory(Path.GetDirectoryName(run.ActiveDaemonPath)!);
        var planted = $$"""{"pid":{{Environment.ProcessId}},"port":{{rival.Port}},"instanceId":"rival-instance","version":"1.0.0","home":null,"stateDir":"{{Path.Combine(run.Root, "elsewhere")}}"}""";
        File.WriteAllText(run.ActiveDaemonPath, planted);
        Assert.NotNull(run.Env["DG_PATH_FENCE"]);

        run.Start();
        await run.WaitForPidFileAsync();
        await run.SignalAndWaitAsync();

        Assert.Equal(planted, File.ReadAllText(run.ActiveDaemonPath));
        Assert.Empty(runner.Calls);
        Assert.Equal("", run.Stderr);
    }

    [Fact]
    public async Task Serve_AnotherHolderOfTheRootLock_MakesTheRecordWriteWaitForTheRelease()
    {
        await using var run = new ServeRun(start: false, unfenced: true);
        StampHome(run);
        var root = Path.GetDirectoryName(run.ActiveDaemonPath)!;
        var release = new TaskCompletionSource();
        var held = new TaskCompletionSource();
        var holder = InstallLock.WithAsync(
            root,
            async () =>
            {
                held.SetResult();
                await release.Task;
                return 0;
            }
        );
        await held.Task;

        run.Start();
        await run.WaitForPidFileAsync();
        await Task.Delay(500, TestContext.Current.CancellationToken);
        Assert.False(File.Exists(run.ActiveDaemonPath));
        release.SetResult();
        await holder;

        Assert.NotNull(await WaitForRecordAsync(run));
    }
}
