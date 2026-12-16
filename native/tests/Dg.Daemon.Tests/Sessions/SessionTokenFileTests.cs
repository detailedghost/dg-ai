using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Sessions;

public sealed class SessionTokenFileTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static string TokenFile(ServeRun run, string sessionId) => Path.Combine(ServeSessions.PathsOf(run).SessionsDir, $"{sessionId}.json");

    [Fact]
    public async Task ClearingASession_RemovesItsTokenFileFromDisk()
    {
        await using var run = ServeSessions.NewRun();
        var id = (await ServeSessions.StartAsync(run, run.Root, Ct)).GetProperty("sessionId").GetString()!;
        Directory.CreateDirectory(ServeSessions.PathsOf(run).SessionsDir);
        await File.WriteAllTextAsync(TokenFile(run, id), "{}", Ct);

        var cleared = await ServeSessions.ClearAsync(run, Ct);

        Assert.Equal(200, cleared);
        Assert.False(File.Exists(TokenFile(run, id)));
    }

    [Fact]
    public async Task ShuttingDown_LeavesTheTokenFileOfALiveSessionInPlace()
    {
        await using var run = ServeSessions.NewRun();
        var id = (await ServeSessions.StartAsync(run, run.Root, Ct)).GetProperty("sessionId").GetString()!;
        Directory.CreateDirectory(ServeSessions.PathsOf(run).SessionsDir);
        await File.WriteAllTextAsync(TokenFile(run, id), "{}", Ct);

        await run.SignalAndWaitAsync();

        Assert.True(File.Exists(TokenFile(run, id)));
    }

    [Fact]
    public async Task ClearingOneSession_LeavesTheTokenFileOfAnotherSessionAlone()
    {
        await using var run = ServeSessions.NewRun();
        var first = (await ServeSessions.StartAsync(run, run.Root, Ct)).GetProperty("sessionId").GetString()!;
        Directory.CreateDirectory(ServeSessions.PathsOf(run).SessionsDir);
        await File.WriteAllTextAsync(TokenFile(run, "unrelated-session"), "{}", Ct);
        await File.WriteAllTextAsync(TokenFile(run, first), "{}", Ct);

        await ServeSessions.ClearAsync(run, Ct);

        Assert.True(File.Exists(TokenFile(run, "unrelated-session")));
        Assert.False(File.Exists(TokenFile(run, first)));
    }
}
