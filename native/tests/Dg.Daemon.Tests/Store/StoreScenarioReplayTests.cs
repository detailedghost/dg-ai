using Dg.Core.Json;

namespace Dg.Daemon.Tests.Store;

public sealed class StoreScenarioReplayTests
{
    public static TheoryData<string> ScenarioNames => new(StoreScenario.Names);

    [Theory]
    [MemberData(nameof(ScenarioNames))]
    public void Replay_BunScenario_GivesTheBunResultsAndTheBunRowsCiphertextIncluded(string name)
    {
        var scenario = StoreScenario.Load(name);
        using var home = scenario.Seed();
        using var rig = scenario.OpenRig(home);

        var results = scenario.Replay(rig);

        Assert.Equal(scenario.ExpectedResults(), results);
        var expected = scenario.ExpectedTables();
        var actual = scenario.ActualTables(home);
        foreach (var (table, rows) in expected)
            Assert.Equal(rows, actual[table]);
    }

    [Theory]
    [MemberData(nameof(ScenarioNames))]
    public void Replay_BunScenario_ReadsBackWhatBunReads(string name)
    {
        var scenario = StoreScenario.Load(name);
        using var home = scenario.Seed();
        using var rig = scenario.OpenRig(home);
        scenario.Replay(rig);
        var reads = scenario.Json.At("reads");

        Assert.Equal(
            reads.List("sessions").Select(json => StoreScenario.DescribeSession(StoreScenario.SessionOf(json))).Order(StringComparer.Ordinal),
            rig.LoadSessions().Select(StoreScenario.DescribeSession).Order(StringComparer.Ordinal)
        );
        foreach (var (sessionId, messages) in reads.At("messages").Properties)
            Assert.Equal(messages.Items.Select(StoreScenario.DescribeMessage), rig.PeekAll(sessionId).Select(StoreScenario.DescribeMessage));
        foreach (var (sessionId, events) in reads.At("statusEvents").Properties)
            Assert.Equal(events.Items.Select(StoreScenario.DescribeEvent), rig.PeekStatusEvents(sessionId).Select(StoreScenario.DescribeEvent));
        foreach (var row in reads.Has("agentMessages") ? reads.List("agentMessages") : [])
        {
            var claimed = rig.ClaimNextAgentMessage(row.Text("identity"), row.Text("sessionId"));
            Assert.Equal(
                string.Join("|", row.Text("id"), row.Text("from"), row.Text("to"), row.Text("body")),
                claimed is null ? "none" : string.Join("|", claimed.Id, claimed.From, claimed.To, claimed.Body)
            );
        }
        foreach (var (sessionId, manifest) in reads.Has("manifests") ? reads.At("manifests").Properties : [])
        {
            var read = rig.ReadCommandManifest(sessionId);
            Assert.Equal(JsJson.Stringify(manifest.At("commands")), JsJson.Stringify(read.Commands!));
            Assert.Equal(manifest.List("subagents").Select(item => item.AsString()), read.Subagents);
        }
    }

    [Theory]
    [MemberData(nameof(ScenarioNames))]
    public void Replay_SameMessagesAndSameInjectedNonces_GiveByteEqualRowsInTwoRuns(string name)
    {
        var scenario = StoreScenario.Load(name);
        Dictionary<string, string> Run()
        {
            using var home = scenario.Seed();
            using (var rig = scenario.OpenRig(home))
                scenario.Replay(rig);
            return StoreScenario.AllTables(home);
        }

        var first = Run();
        var second = Run();

        Assert.Equal(first.Keys.Order(StringComparer.Ordinal), second.Keys.Order(StringComparer.Ordinal));
        foreach (var (table, rows) in first)
            Assert.Equal(rows, second[table]);
    }

    [Fact]
    public void Scenarios_Fixture_CoversEveryStoreOperationOfTheSlice()
    {
        var ops = StoreScenario.Names
            .SelectMany(name => StoreScenario.Load(name).Json.List("ops").Select(op => op.Text("op")))
            .ToHashSet(StringComparer.Ordinal);

        foreach (var op in new[] { "saveSession", "archiveSession", "insertMessage", "insertStatusEvent", "claimNext", "ack", "pruneMessages", "pruneArchive", "recoverStaleClaims" })
            Assert.Contains(op, ops);
    }
}
