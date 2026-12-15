using System.Text;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class DaemonStartupTests
{
    private static readonly DateTimeOffset Epoch = new(2026, 12, 14, 8, 0, 0, TimeSpan.Zero);

    private sealed class Healthz(Func<int, string?> instanceOf) : ILoopbackHttp
    {
        public List<DateTimeOffset> Times { get; } = [];

        public required TimeProvider Clock { get; init; }

        public Task<LoopbackResponse> GetAsync(int port, string path, string hostHeader, TimeSpan timeout, CancellationToken cancellationToken)
        {
            Times.Add(Clock.GetUtcNow());
            return instanceOf(port) is { } id
                ? Task.FromResult(new LoopbackResponse(200, Encoding.UTF8.GetBytes($$"""{"instanceId":"{{id}}"}""")))
                : Task.FromException<LoopbackResponse>(new IOException("connection refused"));
        }
    }

    private static DaemonHandle Handle(string instanceId) => new(4242, 4711, instanceId, new DaemonVersions("1.2.3", 1));

    private static async Task PumpAsync(Task task, StepTimeProvider clock, TimeSpan total, TimeSpan step)
    {
        for (var elapsed = TimeSpan.Zero; elapsed < total && !task.IsCompleted; elapsed += step)
        {
            await Task.Yield();
            clock.Advance(step);
            await Task.Delay(1, TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public void Constants_AreTheBunStartupTimeoutAndPollInterval()
    {
        Assert.Equal(TimeSpan.FromMilliseconds(15_000), DaemonStartup.StartupTimeout);
        Assert.Equal(TimeSpan.FromMilliseconds(100), DaemonStartup.PollInterval);
    }

    [Fact]
    public void LoopbackHostHeader_IsTheLoopbackAddressAndThePort()
    {
        Assert.Equal("127.0.0.1:47823", DaemonStartup.LoopbackHostHeader(47823));
    }

    [Fact]
    public async Task WaitForFreshAsync_PidFileAppearsAfterAWhile_ReturnsItsHandleWithinOnePollOfItsAppearance()
    {
        using var home = new DaemonTestHome();
        var clock = new StepTimeProvider(Epoch);
        var http = new Healthz(_ => "fresh") { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, null, TimeSpan.FromSeconds(15), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromMilliseconds(300), TimeSpan.FromMilliseconds(100));
        Assert.False(wait.IsCompleted);
        PidFile.Write(home.Paths.PidPath, Handle("fresh"));
        await PumpAsync(wait, clock, TimeSpan.FromMilliseconds(300), TimeSpan.FromMilliseconds(100));

        Assert.Equal(Handle("fresh"), await wait);
    }

    [Fact]
    public async Task WaitForFreshAsync_HealthyPidFileWithThePreviousInstanceId_DoesNotEndTheWait()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle("old"));
        var clock = new StepTimeProvider(Epoch);
        var http = new Healthz(_ => "old") { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, "old", TimeSpan.FromSeconds(1), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromSeconds(2), TimeSpan.FromMilliseconds(100));

        Assert.Null(await wait);
        Assert.Empty(http.Times);
    }

    [Fact]
    public async Task WaitForFreshAsync_HealthyPidFileWithANewInstanceId_EndsTheWaitWithItsHandle()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle("old"));
        var clock = new StepTimeProvider(Epoch);
        var http = new Healthz(_ => "new") { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, "old", TimeSpan.FromSeconds(15), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromMilliseconds(300), TimeSpan.FromMilliseconds(100));
        Assert.False(wait.IsCompleted);
        PidFile.Write(home.Paths.PidPath, Handle("new"));
        await PumpAsync(wait, clock, TimeSpan.FromMilliseconds(300), TimeSpan.FromMilliseconds(100));

        Assert.Equal(Handle("new"), await wait);
    }

    [Fact]
    public async Task WaitForFreshAsync_NoPreviousPidFile_AcceptsTheFirstHealthyPidFile()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle("first"));
        var clock = new StepTimeProvider(Epoch);
        var http = new Healthz(_ => "first") { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, null, TimeSpan.FromSeconds(1), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromSeconds(1), TimeSpan.FromMilliseconds(100));

        Assert.Equal(Handle("first"), await wait);
        Assert.Single(http.Times);
    }

    [Fact]
    public async Task WaitForFreshAsync_DaemonWhoseFirstProbeFails_IsAcceptedAtTheNextPollThatItAnswers()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle("slow"));
        var clock = new StepTimeProvider(Epoch);
        var probes = 0;
        var http = new Healthz(_ => ++probes == 1 ? null : "slow") { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, null, TimeSpan.FromSeconds(1), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromSeconds(1), TimeSpan.FromMilliseconds(100));

        Assert.Equal(Handle("slow"), await wait);
        Assert.Equal(2, http.Times.Count);
        Assert.Equal(TimeSpan.FromMilliseconds(100), http.Times[1] - http.Times[0]);
    }

    [Fact]
    public async Task WaitForFreshAsync_PidFileOfADaemonThatDoesNotAnswer_IsNotAccepted()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle("fresh"));
        var clock = new StepTimeProvider(Epoch);
        var http = new Healthz(_ => null) { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, null, TimeSpan.FromSeconds(1), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromSeconds(2), TimeSpan.FromMilliseconds(100));

        Assert.Null(await wait);
    }

    [Fact]
    public async Task WaitForFreshAsync_NothingBecomesHealthy_PollsEveryHundredMillisecondsAndGivesUpAtTheTimeout()
    {
        using var home = new DaemonTestHome();
        PidFile.Write(home.Paths.PidPath, Handle("fresh"));
        var clock = new StepTimeProvider(Epoch);
        var http = new Healthz(_ => null) { Clock = clock };

        var wait = DaemonStartup.WaitForFreshAsync(home.Paths, null, TimeSpan.FromMilliseconds(1000), clock, http, TestContext.Current.CancellationToken);
        await PumpAsync(wait, clock, TimeSpan.FromMilliseconds(900), TimeSpan.FromMilliseconds(100));
        Assert.False(wait.IsCompleted);
        await PumpAsync(wait, clock, TimeSpan.FromMilliseconds(300), TimeSpan.FromMilliseconds(100));

        Assert.Null(await wait);
        Assert.All(http.Times.Zip(http.Times.Skip(1)), pair => Assert.Equal(TimeSpan.FromMilliseconds(100), pair.Second - pair.First));
        Assert.InRange(http.Times.Count, 10, 11);
    }
}
