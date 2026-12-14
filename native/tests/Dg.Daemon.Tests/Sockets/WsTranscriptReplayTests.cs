using Dg.Daemon.Wire;
using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Sockets;

public sealed class WsTranscriptReplayTests
{
    private static readonly string[] Required =
    [
        "upgrade-pin-moz-origin", "upgrade-pin-chrome-origin", "upgrade-chrome-origin-not-constant", "upgrade-stale-chrome-pin-rewritten",
        "upgrade-pin-mismatch", "upgrade-foreign-host-refused", "upgrade-local-page", "upgrade-get-without-upgrade", "connect-accepted",
        "connect-protocol-mismatch", "connect-non-integer-protocol-version", "connect-invalid-session", "connect-pins-origin-after-handshake",
        "connect-pw-ext-verb-limits", "connect-empty-extension-version", "link-ready-extension-peer", "link-ready-page-and-stale-pin",
        "frame-before-link-ready", "session-adopt-on-start", "start-extension-linked-false", "user-message-ack", "user-message-body-too-large",
        "history-request-order", "session-close-page", "session-close-unknown", "session-disconnect-ws", "config-frames", "session-create-on-ws",
        "keepalive-no-reply", "protocol-mismatch-and-unknown-type", "later-slice-frames", "credentials-request-invalid", "pw-ext-credential-frames", "session-closed-sigterm", "session-closed-other-reason",
        "session-list-on-change", "invalid-frame-budget-malformed-json", "invalid-frame-budget-error-frames", "payload-over-chat-max",
        "payload-over-host-cap", "history-request-limit-and-cut",
    ];

    public static TheoryData<string, string> Scenarios() => WsTranscripts.Names();

    [Fact]
    public void Manifest_ListsEveryRequiredScenarioExactlyOnceAndEachFileHoldsItsNames()
    {
        var manifest = WsTranscripts.Load("manifest.json");
        var names = WsTranscripts.Scenarios().Select(item => item.Scenario.GetProperty("name").GetString()!).ToList();

        Assert.Equal(names.Count, names.Distinct().Count());
        foreach (var required in Required)
            Assert.Contains(required, names);
        Assert.Equal(Required.Order(StringComparer.Ordinal), manifest.GetProperty("required").EnumerateArray().Select(item => item.GetString()!).Order(StringComparer.Ordinal));
        foreach (var file in WsTranscripts.Files)
        {
            Assert.Equal(
                WsTranscripts.Load($"{file}.json").GetProperty("scenarios").EnumerateArray().Select(scenario => scenario.GetProperty("name").GetString()),
                manifest.GetProperty("files").GetProperty(file).EnumerateArray().Select(item => item.GetString())
            );
        }
    }

    [Fact]
    public void Manifest_PinsTheLimitsTheNativeConstantsMustEqual()
    {
        var limits = WsTranscripts.Load("manifest.json").GetProperty("limits");

        Assert.Equal(ChatFormat.MaxPayloadBytes, limits.GetProperty("chatMaxPayloadBytes").GetInt32());
        Assert.Equal(ChatFormat.MaxMessageBodyBytes, limits.GetProperty("chatMaxMessageBodyBytes").GetInt32());
        Assert.Equal(SocketLimits.PayloadHeadroomBytes, limits.GetProperty("payloadHeadroomBytes").GetInt32());
        Assert.Equal(SocketLimits.InvalidFrameBudget, limits.GetProperty("invalidFrameBudget").GetInt32());
        Assert.Equal(SocketLimits.AgentGoneDelayMs, limits.GetProperty("agentGoneDelayMs").GetInt32());
        Assert.Equal(SocketLimits.HistoryTailRowLimit, limits.GetProperty("historyTailRowLimit").GetInt32());
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task ReducerHarness_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        Assert.SkipWhen(name == WsReplay.HostCapScenario, "the host closes above the frame cap; the reducer never sees that frame");
        var scenario = JsonNode.Parse(WsTranscripts.Find(file, name).GetRawText())!;
        await using var driver = new WsReducerDriver(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task InMemoryHost_ReplaysTheBunTranscript_WithTheSameFramesInTheSameOrder(string file, string name)
    {
        Assert.SkipWhen(name == WsReplay.HostCapScenario, "the in-memory host has no frame cap; the real host test covers it");
        var scenario = JsonNode.Parse(WsTranscripts.Find(file, name).GetRawText())!;
        await using var driver = await WsHostDriver.StartAsync(scenario);

        await WsReplay.RunAsync(scenario, driver);
    }
}
