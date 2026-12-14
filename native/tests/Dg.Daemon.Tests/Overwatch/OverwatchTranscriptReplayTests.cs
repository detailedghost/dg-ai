using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Overwatch;

public sealed class OverwatchTranscriptReplayTests
{
    public static TheoryData<string, string> Scenarios() => OverwatchTranscripts.Names();

    [Fact]
    public void Fixtures_HoldEveryRequiredScenarioExactlyOnce()
    {
        var names = OverwatchTranscripts.Scenarios().Select(item => item.Scenario.GetProperty("name").GetString()!).ToList();

        Assert.Equal(names.Count, names.Distinct().Count());
        foreach (var required in OverwatchTranscripts.Required)
            Assert.Contains(required, names);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task ReducerHarness_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        Assert.True(OverwatchTranscripts.Files.Count > 0, "pkg/common/fixtures/daemon/overwatch holds no transcript file");
        var scenario = JsonNode.Parse(OverwatchTranscripts.Find(file, name).GetRawText())!;
        await using var driver = new WsReducerDriver(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task InMemoryHost_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        Assert.True(OverwatchTranscripts.Files.Count > 0, "pkg/common/fixtures/daemon/overwatch holds no transcript file");
        var scenario = JsonNode.Parse(OverwatchTranscripts.Find(file, name).GetRawText())!;
        Assert.SkipWhen(scenario["reducerOnly"]?.GetValue<bool>() == true, "the long timer paths run only on the fake clock");
        await using var driver = await WsHostDriver.StartAsync(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }
}
