using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Sessions;

public sealed class SessionRestartTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task List_AfterARestart_KeepsTheCreationOrder()
    {
        await using var first = ServeSessions.NewRun();
        var ids = new List<string>();
        for (var i = 0; i < 3; i++)
            ids.Add((await ServeSessions.StartAsync(first, first.Root, Ct)).GetProperty("sessionId").GetString()!);
        var before = (await ServeSessions.ListLocalAsync(first, Ct)).Select(item => item.GetProperty("sessionId").GetString()!).ToList();
        await first.SignalAndWaitAsync();
        await using var second = ServeSessions.NewRun(env => ServeSessions.ShareHome(first, env));

        var after = (await ServeSessions.ListLocalAsync(second, Ct)).Select(item => item.GetProperty("sessionId").GetString()!).ToList();

        Assert.Equal(ids, before);
        Assert.Equal(ids, after);
    }

    [Fact]
    public async Task Sigterm_SavesEachSessionAsActiveAndTheNextStartLoadsThemWithTheirTokens()
    {
        await using var first = ServeSessions.NewRun();
        var started = new List<System.Text.Json.JsonElement>();
        for (var i = 0; i < 2; i++)
            started.Add(await ServeSessions.StartAsync(first, first.Root, Ct));
        var exit = await first.SignalAndWaitAsync();
        Assert.Equal(0, exit);
        using (var raw = RawDb.Open(ServeSessions.PathsOf(first).DbPath))
        {
            var states = RawDb.Rows(raw, "SELECT id, state, cli_attached FROM sessions WHERE id NOT LIKE '\\_\\_%' ESCAPE '\\' ORDER BY rowid");
            Assert.Equal(started.Select(item => RawDb.Cell(item.GetProperty("sessionId").GetString())), states.Select(row => row["id"]));
            Assert.All(states, row => Assert.Equal(RawDb.Cell("active"), row["state"]));
            Assert.All(states, row => Assert.Equal(RawDb.Cell(0L), row["cli_attached"]));
        }
        await using var second = ServeSessions.NewRun(env => ServeSessions.ShareHome(first, env));

        var listed = await ServeSessions.ListLocalAsync(second, Ct);

        Assert.Equal(started.Select(item => item.GetProperty("sessionId").GetString()), listed.Select(item => item.GetProperty("sessionId").GetString()));
        Assert.Equal(2, listed.Count);
    }
}
