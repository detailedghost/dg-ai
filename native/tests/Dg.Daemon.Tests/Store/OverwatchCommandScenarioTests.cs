namespace Dg.Daemon.Tests.Store;

public sealed class OverwatchCommandScenarioTests
{
    private static readonly string[] Folders = ["overwatch/store", "dispatch/store"];

    public static TheoryData<string, string> Scenarios()
    {
        var data = new TheoryData<string, string>();
        foreach (var folder in Folders)
        {
            foreach (var name in StoreScenario.NamesIn(folder))
                data.Add(folder, name);
        }
        return data;
    }

    [Fact]
    public void Fixtures_HoldABoardScenarioAndAnInvocationScenario()
    {
        Assert.NotEmpty(StoreScenario.NamesIn("overwatch/store"));
        Assert.NotEmpty(StoreScenario.NamesIn("dispatch/store"));
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public void Replay_BunScenarioWithInjectedNonces_GivesTheBunResultsAndTheBunRowsCiphertextIncluded(string folder, string name)
    {
        var scenario = StoreScenario.LoadFrom(folder, name);
        using var home = scenario.Seed();
        using var rig = scenario.OpenRig(home);

        var results = scenario.Replay(rig);

        Assert.Equal(scenario.ExpectedResults(), results);
        var actual = scenario.ActualTables(home);
        foreach (var (table, rows) in scenario.ExpectedTables())
            Assert.Equal(rows, actual[table]);
    }
}
