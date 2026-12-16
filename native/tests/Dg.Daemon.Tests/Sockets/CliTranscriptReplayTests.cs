using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Sockets;

public sealed class CliTranscriptReplayTests
{
    private static readonly string[] Required =
    [
        "upgrade-valid-session", "upgrade-bad-token", "upgrade-unknown-session", "upgrade-browser-origin", "upgrade-grant-headers",
        "recv-empty-nonblocking", "recv-delivered-immediately", "recv-delivered-after-wait", "recv-timeout", "recv-timeout-zero",
        "recv-closed-by-session-close", "recv-closed-by-sigterm", "recv-redelivery-after-lease", "recv-ack-stops-redelivery",
        "send-to-page", "send-to-agent-identity", "send-body-too-large", "progress-frames", "manifest-publish-broadcast",
        "manifest-subagent-mention-reaches-recv", "manifest-over-cap", "manifest-forbidden-host", "manifest-unresolvable", "manifest-symlink-to-forbidden-host",
        "presence-attach-progress-quiet", "session-closed-fanout-order", "agent-gone-after-manifest-broadcast",
        "invalid-recv-block", "invalid-ack-empty-claim", "invalid-send-blank-to", "invalid-progress-state", "cli-frame-on-ws",
    ];

    public static TheoryData<string, string> Scenarios() => CliTranscripts.Names();

    [Fact]
    public void Manifest_ListsEveryRequiredScenarioExactlyOnceAndEachFileHoldsItsNames()
    {
        var manifest = CliTranscripts.Load("manifest.json");
        var names = CliTranscripts.Scenarios().Select(item => item.Scenario.GetProperty("name").GetString()!).ToList();

        Assert.Equal(names.Count, names.Distinct().Count());
        foreach (var required in Required)
            Assert.Contains(required, names);
        Assert.Equal(Required.Order(StringComparer.Ordinal), manifest.GetProperty("required").EnumerateArray().Select(item => item.GetString()!).Order(StringComparer.Ordinal));
        foreach (var file in CliTranscripts.Files)
        {
            Assert.Equal(
                CliTranscripts.Load($"{file}.json").GetProperty("scenarios").EnumerateArray().Select(scenario => scenario.GetProperty("name").GetString()),
                manifest.GetProperty("files").GetProperty(file).EnumerateArray().Select(item => item.GetString())
            );
        }
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task ReducerHarness_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        var scenario = JsonNode.Parse(CliTranscripts.Find(file, name).GetRawText())!;
        Assert.SkipWhen(OperatingSystem.IsWindows() && scenario["bin"] is not null, "needs POSIX executables and symlinks");
        await using var driver = new WsReducerDriver(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task InMemoryHost_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        var scenario = JsonNode.Parse(CliTranscripts.Find(file, name).GetRawText())!;
        Assert.SkipWhen(OperatingSystem.IsWindows() && scenario["bin"] is not null, "needs POSIX executables and symlinks");
        Assert.SkipWhen(scenario["reducerOnly"]?.GetValue<bool>() == true, "the long timer paths run only on the fake clock");
        await using var driver = await WsHostDriver.StartAsync(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }
}
