using Dg.Core.Daemon;

namespace Dg.Daemon.Tests.Serve;

public sealed class BindRivalTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);
    private readonly string _root = Directory.CreateTempSubdirectory("dg-daemon-rival-").FullName;

    private string PidPath => Path.Combine(_root, "daemon.pid");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static DaemonHandle Handle(int port, string instance) =>
        new(Environment.ProcessId, port, instance, new DaemonVersions("9.9.9", 1));

    [Fact]
    public async Task AwaitAsync_NoPidFile_GivesUpWithNullAfterTheBudget()
    {
        var started = TimeProvider.System.GetTimestamp();

        var rival = await BindRival.AwaitAsync(PidPath, TimeProvider.System, TestContext.Current.CancellationToken);

        Assert.Null(rival);
        Assert.True(TimeProvider.System.GetElapsedTime(started) >= BindRival.Budget);
    }

    [Fact]
    public async Task AwaitAsync_PidFileNamesAPortWithNoDaemon_GivesUpWithNull()
    {
        using var free = new System.Net.Sockets.TcpListener(System.Net.IPAddress.Loopback, 0);
        free.Start();
        var port = ((System.Net.IPEndPoint)free.LocalEndpoint).Port;
        free.Stop();
        PidFile.Write(PidPath, Handle(port, "ghost"));

        var rival = await BindRival.AwaitAsync(PidPath, TimeProvider.System, TestContext.Current.CancellationToken);

        Assert.Null(rival);
    }

    [Fact]
    public async Task AwaitAsync_PidFileNamesALiveDaemonWithAnotherInstanceId_GivesUpWithNull()
    {
        using var live = new StubHealthz("real-instance");
        PidFile.Write(PidPath, Handle(live.Port, "stale-instance"));

        var rival = await BindRival.AwaitAsync(PidPath, TimeProvider.System, TestContext.Current.CancellationToken);

        Assert.Null(rival);
    }

    [Fact]
    public async Task AwaitAsync_RivalWritesItsPidFileInsideTheBudget_ReturnsItsHandle()
    {
        using var live = new StubHealthz("rival-instance");
        var waiting = BindRival.AwaitAsync(PidPath, TimeProvider.System, TestContext.Current.CancellationToken);

        PidFile.Write(PidPath, Handle(live.Port, "rival-instance"));
        var rival = await waiting.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal("rival-instance", rival?.InstanceId);
    }

    [Fact]
    public async Task AwaitAsync_LiveRivalAlreadyThere_ReturnsWithoutWaitingForTheBudget()
    {
        using var live = new StubHealthz("rival-instance");
        PidFile.Write(PidPath, Handle(live.Port, "rival-instance"));
        var started = TimeProvider.System.GetTimestamp();

        var rival = await BindRival.AwaitAsync(PidPath, TimeProvider.System, TestContext.Current.CancellationToken);

        Assert.NotNull(rival);
        Assert.True(TimeProvider.System.GetElapsedTime(started) < BindRival.Budget);
    }

    [Fact]
    public async Task AwaitAsync_CanceledToken_ThrowsOperationCanceled()
    {
        using var cancel = new CancellationTokenSource();
        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => BindRival.AwaitAsync(PidPath, TimeProvider.System, cancel.Token));
    }
}
