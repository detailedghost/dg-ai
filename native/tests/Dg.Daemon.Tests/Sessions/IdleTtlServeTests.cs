using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Sessions;

public sealed class IdleTtlServeTests
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task Serve_IdleWindowOf200MsAndNoSession_ExitsZeroAndRemovesThePidFile()
    {
        await using var run = ServeSessions.NewRun(env => env["DG_IDLE_TTL_MS"] = "200");

        var exit = await run.Exit.WaitAsync(Limit, Ct);

        Assert.Equal(0, exit);
        Assert.Null(run.PidFileNow());
        Assert.Contains(run.LogLines(), line => line.Contains("idle TTL expired with no sessions, connections, enabled jobs or running services", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Serve_StartInsideTheWindow_KeepsTheDaemonAliveAndTheWindowRunsAgainOnceTheSessionIsGone()
    {
        await using var run = ServeSessions.NewRun(env => env["DG_IDLE_TTL_MS"] = "1500");
        await run.WaitForPidFileAsync();
        await ServeSessions.StartAsync(run, run.Root, Ct);

        await Task.Delay(2_500, Ct);
        Assert.False(run.Exit.IsCompleted, "the session must pin the daemon past the window");
        var cleared = await ServeSessions.ClearAsync(run, Ct);
        var exit = await run.Exit.WaitAsync(Limit, Ct);

        Assert.Equal(200, cleared);
        Assert.Equal(0, exit);
        Assert.Null(run.PidFileNow());
    }

    [Fact]
    public async Task Serve_SessionLeftAloneForTheSessionTtl_IsReapedAndTheDaemonThenExits()
    {
        await using var run = ServeSessions.NewRun(env =>
        {
            env["DG_SESSION_TTL_MS"] = "300";
            env["DG_IDLE_TTL_MS"] = "1500";
        });
        await ServeSessions.StartAsync(run, run.Root, Ct);

        var exit = await run.Exit.WaitAsync(Limit, Ct);

        Assert.Equal(0, exit);
        Assert.Null(run.PidFileNow());
        Assert.Contains(run.LogLines(), line => line.Contains("(expired)", StringComparison.Ordinal));
    }
}
