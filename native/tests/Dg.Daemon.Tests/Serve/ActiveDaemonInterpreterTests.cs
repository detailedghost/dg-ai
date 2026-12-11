#pragma warning disable xUnit1051
using System.Collections.Concurrent;
using Dg.Core.Files;
using Dg.Daemon.Gate;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Serve;

public sealed class ActiveDaemonInterpreterTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-active-interpreter-").FullName;

    private string RecordPath => Path.Combine(_root, "user-state", "active-daemon.json");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static ActiveDaemonRecord Mine(string instanceId = "mine") =>
        new(Environment.ProcessId, 47002, instanceId, "/homes/mine", "/states/mine", "9.9.9");

    private ActiveDaemonInterpreter Interpreter() => new(RecordPath, TimeProvider.System);

    private static readonly IMessagePoster NoPoster = new DiscardingPoster();

    private sealed class DiscardingPoster : IMessagePoster
    {
        public void Post(IDaemonMessage message) { }
    }

    private sealed class RecordingPoster : IMessagePoster
    {
        public ConcurrentQueue<IDaemonMessage> Posted { get; } = [];

        public void Post(IDaemonMessage message) => Posted.Enqueue(message);
    }

    private async Task UntilAsync(Func<bool> done)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        while (!done())
            await Task.Delay(10, cts.Token);
    }

    private async Task WriteAsync(ActiveDaemonRecord record)
    {
        Interpreter().Run(new WriteActiveDaemon(record), NoPoster);
        await UntilAsync(
            () => Directory.Exists(Path.GetDirectoryName(RecordPath)) && ActiveDaemonFile.Read(RecordPath) == record
                && Directory.GetFileSystemEntries(Path.GetDirectoryName(RecordPath)!).Length == 1
        );
    }

    [Fact]
    public void Handles_OnlyTheTwoActiveDaemonEffects()
    {
        var interpreter = Interpreter();

        Assert.True(interpreter.Handles(new WriteActiveDaemon(Mine())));
        Assert.True(interpreter.Handles(new RemoveActiveDaemon("mine")));
        Assert.False(interpreter.Handles(new RemoveOwnPidFile("mine")));
    }

    [Fact]
    public async Task Run_Write_CreatesTheRecordAtMode0600WithTheFieldsAndNoTempFile()
    {
        await WriteAsync(Mine());

        Assert.Equal(Mine(), ActiveDaemonFile.Read(RecordPath));
        if (!OperatingSystem.IsWindows())
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(RecordPath));
        Assert.Equal([RecordPath], Directory.GetFiles(Path.GetDirectoryName(RecordPath)!));
    }

    [Fact]
    public async Task Run_Write_ReplacesTheRecordOfAnotherDaemon()
    {
        await WriteAsync(Mine("first"));

        await WriteAsync(Mine("second"));

        Assert.Equal("second", ActiveDaemonFile.Read(RecordPath)!.InstanceId);
    }

    [Fact]
    public async Task Run_Remove_DeletesTheRecordThatMatchesPidAndInstanceAndCompletesTheStage()
    {
        await WriteAsync(Mine());

        var next = Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster);

        Assert.False(File.Exists(RecordPath));
        Assert.Equal(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon), next);
    }

    [Fact]
    public async Task Run_Remove_KeepsTheRecordOfAnotherInstance()
    {
        await WriteAsync(Mine("theirs"));

        var next = Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster);

        Assert.Equal("theirs", ActiveDaemonFile.Read(RecordPath)!.InstanceId);
        Assert.Equal(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon), next);
    }

    [Fact]
    public async Task Run_Remove_KeepsTheRecordOfAnotherPid()
    {
        await WriteAsync(Mine() with { Pid = Environment.ProcessId + 100_000 });

        Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster);

        Assert.True(File.Exists(RecordPath));
    }

    [Fact]
    public void Run_Remove_NoRecordOrAnUnreadableOne_StillCompletesTheStage()
    {
        Assert.Equal(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon), Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster));
        Directory.CreateDirectory(Path.GetDirectoryName(RecordPath)!);
        File.WriteAllText(RecordPath, "{not json");

        Assert.Equal(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon), Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster));
        Assert.Equal("{not json", File.ReadAllText(RecordPath));
    }

    [Fact]
    public async Task Run_Write_WhileAnotherOwnerHoldsTheInstallLock_ReturnsAtOnceAndWritesAfterTheRelease()
    {
        var directory = Path.GetDirectoryName(RecordPath)!;
        var release = new TaskCompletionSource();
        var held = new TaskCompletionSource();
        var holder = InstallLock.WithAsync(
            directory,
            async () =>
            {
                held.SetResult();
                await release.Task;
                return 0;
            }
        );
        await held.Task;

        var returned = Task.Run(() => Interpreter().Run(new WriteActiveDaemon(Mine()), NoPoster));
        await returned.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await Task.Delay(300, TestContext.Current.CancellationToken);
        Assert.False(File.Exists(RecordPath));
        release.SetResult();
        await holder;
        await UntilAsync(() => ActiveDaemonFile.Read(RecordPath) == Mine());

        Assert.Equal(Mine(), ActiveDaemonFile.Read(RecordPath));
    }

    [Fact]
    public async Task Run_Write_RecordDirectoryCannotBeCreated_PostsEffectFailed()
    {
        File.WriteAllText(Path.Combine(_root, "user-state"), "a file where the directory belongs");
        var poster = new RecordingPoster();
        var write = new WriteActiveDaemon(Mine());

        Interpreter().Run(write, poster);
        await UntilAsync(() => !poster.Posted.IsEmpty);

        Assert.Equal(write, Assert.IsType<EffectFailed>(Assert.Single(poster.Posted)).Effect);
    }

    [Fact]
    public async Task Run_Remove_KeepsTheRecordWhenPidAndInstanceBothDiffer()
    {
        await WriteAsync(Mine("theirs") with { Pid = Environment.ProcessId + 100_000 });

        Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster);

        Assert.Equal("theirs", ActiveDaemonFile.Read(RecordPath)!.InstanceId);
    }

    [Fact]
    public void Run_Remove_RecordDirectoryMissing_CreatesNothingAndCompletesTheStage()
    {
        var next = Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster);

        Assert.False(Directory.Exists(Path.GetDirectoryName(RecordPath)));
        Assert.Equal(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon), next);
    }

    [Fact]
    public async Task Run_Remove_LeavesNoLockFileBehind()
    {
        await WriteAsync(Mine());

        Interpreter().Run(new RemoveActiveDaemon("mine"), NoPoster);

        Assert.Empty(Directory.GetFileSystemEntries(Path.GetDirectoryName(RecordPath)!));
    }

    [Fact]
    public async Task Run_Write_OverAnExistingWorldReadableRecord_ReplacesItAtMode0600ByRename()
    {
        if (OperatingSystem.IsWindows())
            return;
        Directory.CreateDirectory(Path.GetDirectoryName(RecordPath)!);
        File.WriteAllText(RecordPath, "{}");
        File.SetUnixFileMode(RecordPath, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);
        var before = File.GetUnixFileMode(RecordPath);

        await WriteAsync(Mine());

        Assert.NotEqual(before, File.GetUnixFileMode(RecordPath));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(RecordPath));
        Assert.Equal(Mine(), ActiveDaemonFile.Read(RecordPath));
    }

    [Fact]
    public void Run_Write_NoRecordPath_WritesNothing()
    {
        new ActiveDaemonInterpreter(null, TimeProvider.System).Run(new WriteActiveDaemon(Mine()), NoPoster);

        Assert.False(Directory.Exists(Path.GetDirectoryName(RecordPath)));
    }

    [Fact]
    public async Task Run_Write_QueuedBehindAHeldLockWhenRemoveRuns_LeavesNoRecordAfterTheRelease()
    {
        var directory = Path.GetDirectoryName(RecordPath)!;
        var release = new TaskCompletionSource();
        var held = new TaskCompletionSource();
        var holder = InstallLock.WithAsync(
            directory,
            async () =>
            {
                held.SetResult();
                await release.Task;
                return 0;
            }
        );
        await held.Task;
        var time = new ManualTimeProvider(DateTimeOffset.UnixEpoch);
        var interpreter = new ActiveDaemonInterpreter(RecordPath, time);
        interpreter.Run(new WriteActiveDaemon(Mine()), NoPoster);

        var remove = Task.Run(() => interpreter.Run(new RemoveActiveDaemon("mine"), NoPoster));
        await Task.Delay(200, TestContext.Current.CancellationToken);
        release.SetResult();
        await holder;
        await remove.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        time.Advance(TimeSpan.FromSeconds(10));
        await Task.Delay(300, TestContext.Current.CancellationToken);

        Assert.False(File.Exists(RecordPath));
    }
}
