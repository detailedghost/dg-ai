using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Relay;

public sealed class RelayTranscriptReplayTests
{
    private static readonly string[] Required =
    [
        "relay-no-extension",
        "relay-old-extension",
        "relay-two-extension-peers",
        "relay-refused-version-burns-id",
        "relay-verb-not-listed",
        "relay-dg-site-listed",
        "relay-dg-site-peer-without-the-verb",
        "relay-dg-site-peer-with-no-verb-list",
        "relay-proto-duplicate-same-requester",
        "relay-proto-duplicate-other-requester",
        "relay-used-request-id",
        "relay-cap-requester",
        "relay-cap-pending",
        "relay-cap-session-ids",
        "relay-timeout-last-status",
        "relay-proto-fractional-timeout",
        "relay-late-answer-after-timeout",
        "relay-answer-ok-pw-ext",
        "relay-answer-ok-inbox",
        "relay-answer-ok-proto",
        "relay-cancel",
        "relay-requester-closes",
        "relay-extension-closes",
        "relay-session-close-two-features",
        "relay-result-validation-failure-stays-pending",
        "relay-oversize-1048577",
        "relay-oversize-1052672",
        "relay-oversize-not-json",
        "relay-oversize-wrong-token",
        "relay-pw-ext-revoked",
        "relay-pw-ext-stop",
        "relay-inbox-profile-operations",
        "relay-inbox-cache-operations",
    ];

    public static TheoryData<string, string> Scenarios() => RelayTranscripts.Names();

    [Fact]
    public void Manifest_ListsEveryRequiredScenarioExactlyOnceAndEachFileHoldsItsNames()
    {
        var manifest = RelayTranscripts.Load("manifest.json");
        var names = RelayTranscripts.Scenarios().Select(item => item.Scenario.GetProperty("name").GetString()!).ToList();

        Assert.NotEmpty(names);
        Assert.Equal(names.Count, names.Distinct().Count());
        foreach (var required in Required)
            Assert.Contains(required, names);
        Assert.Equal(Required.Order(StringComparer.Ordinal), manifest.GetProperty("required").EnumerateArray().Select(item => item.GetString()!).Order(StringComparer.Ordinal));
        foreach (var file in RelayTranscripts.Files)
        {
            Assert.Equal(
                RelayTranscripts.Load($"{file}.json").GetProperty("scenarios").EnumerateArray().Select(scenario => scenario.GetProperty("name").GetString()),
                manifest.GetProperty("files").GetProperty(file).EnumerateArray().Select(item => item.GetString())
            );
        }
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task ReducerHarness_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        var scenario = JsonNode.Parse(RelayTranscripts.Find(file, name).GetRawText())!;
        await using var driver = new WsReducerDriver(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task InMemoryHost_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        var scenario = JsonNode.Parse(RelayTranscripts.Find(file, name).GetRawText())!;
        Assert.SkipWhen(scenario["reducerOnly"]?.GetValue<bool>() == true, "the long timer paths run only on the fake clock");
        await using var driver = await WsHostDriver.StartAsync(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }
}
