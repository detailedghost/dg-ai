using Dg.Core.Json;
using Dg.Daemon.Tests.Rig;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class RelayFrameRowTests
{
    private static readonly string[] PwExtRows =
    [
        "invalid/cli-frame-as-chat-frame",
        "invalid/cli-pw-ext-cancel-unknown-field",
        "invalid/cli-pw-ext-cancel-wrong-type",
        "invalid/cli-pw-ext-phi-sites-bad-key",
        "invalid/cli-pw-ext-unknown-field",
        "invalid/frame-missing-protocol-version",
        "invalid/frame-missing-session-id",
        "invalid/pw-ext-cancel-unknown-field",
        "invalid/pw-ext-request-unknown-verb",
        "invalid/pw-ext-request-zero-timeout",
        "invalid/pw-ext-result-ok-without-data",
        "valid/cli-pw-ext-cancel",
        "valid/cli-pw-ext-request",
        "valid/cli-pw-ext-request-phi-sites",
        "valid/pw-ext-browser-cancel",
        "valid/pw-ext-browser-request",
        "valid/pw-ext-browser-result-error",
        "valid/pw-ext-browser-result-ok",
    ];

    private static readonly string[] ProtoAndInboxRows =
    [
        "invalid/cli-inbox-bad-operation",
        "invalid/cli-inbox-bad-protocol-version",
        "invalid/cli-proto-bad-phase",
        "invalid/inbound-frame-missing-token",
        "invalid/inbox-result-failed-without-error",
        "invalid/inbox-result-ok-with-error",
        "invalid/inbox-result-unknown-field",
        "invalid/outbound-frame-with-token",
        "invalid/proto-progress-empty-status",
        "invalid/proto-request-bad-phase",
        "invalid/proto-result-error-and-not-ready",
        "valid/cli-inbox-request",
        "valid/cli-proto-request",
        "valid/inbox-browser-request",
        "valid/inbox-browser-result-error",
        "valid/inbox-browser-result-ok",
        "valid/proto-browser-progress",
        "valid/proto-browser-request",
        "valid/proto-browser-result-error",
        "valid/proto-browser-result-not-ready",
        "valid/proto-browser-result-verdict",
    ];

    private static readonly string[] GenericChatFrameRows =
    [
        "invalid/error-empty-message",
        "invalid/error-unknown-code",
        "invalid/frame-unknown-type",
        "valid/error-invalid-session",
        "valid/error-plain",
    ];

    public static TheoryData<string> ReplayedRows { get; } = [.. PwExtRows.Concat(GenericChatFrameRows).Order(StringComparer.Ordinal)];

    private static string Directory(string row) => RepoPaths.Combine("pkg", "common", "fixtures", "relay", row[..row.IndexOf('/', StringComparison.Ordinal)]);

    private static JsValue Load(string row) =>
        JsJson.Parse(File.ReadAllBytes(Path.Combine(Directory(row), $"{row[(row.IndexOf('/', StringComparison.Ordinal) + 1)..]}.json")));

    private static IEnumerable<string> OnDisk() =>
        new[] { "valid", "invalid" }.SelectMany(folder =>
            System.IO.Directory.GetFiles(RepoPaths.Combine("pkg", "common", "fixtures", "relay", folder), "*.json")
                .Select(file => $"{folder}/{Path.GetFileNameWithoutExtension(file)}")
        );

    [Fact]
    public void Rows_EveryRelayFixtureFile_IsListedByThePwExtSliceOrTheProtoAndInboxSliceOrAsAGenericChatFrame()
    {
        var listed = PwExtRows.Concat(ProtoAndInboxRows).Concat(GenericChatFrameRows).ToList();

        Assert.Equal(listed.Count, listed.Distinct(StringComparer.Ordinal).Count());
        Assert.Equal(OnDisk().Order(StringComparer.Ordinal), listed.Order(StringComparer.Ordinal));
    }

    [Fact]
    public void Rows_PwExtList_HoldsExactlyTheRowsOfAPwExtFrameOrValidator()
    {
        var found = OnDisk()
            .Where(row =>
            {
                var fixture = Load(row);
                return fixture.Text("validator").EndsWith(":pw-ext", StringComparison.Ordinal)
                    || fixture.At("frame").Text("type").Contains("pw-ext-", StringComparison.Ordinal);
            })
            .Order(StringComparer.Ordinal);

        Assert.Equal(PwExtRows.Order(StringComparer.Ordinal), found);
    }

    [Theory]
    [MemberData(nameof(ReplayedRows))]
    public void Validate_RelayFixtureRow_IsAcceptedOrRejectedWithTheListedError(string row)
    {
        var fixture = Load(row);
        var wrapped = new WireRow(row, fixture);

        var outcome = PwExtWireRunner.Chat(wrapped);

        if (row.StartsWith("valid/", StringComparison.Ordinal))
        {
            Assert.True(outcome.Ok, $"{row}: rejected with {outcome.Error}");
            return;
        }
        Assert.False(outcome.Ok, $"{row}: accepted");
        Assert.Equal(fixture.Text("error"), outcome.Error);
    }

    [Fact]
    public void RelayWire_ValidPwExtBrowserRequest_IsAcceptedByTheArm()
    {
        var frame = Load("valid/pw-ext-browser-request").At("frame");

        var result = RelayWire.Validate("pw-ext-browser-request", frame, "chat frame");

        Assert.True(result.IsOk, result.Error);
    }

    [Fact]
    public void Relay_FixtureRowsOfTheRelayArea_AreReplayedFromTheRawInputBytes()
    {
        var rows = PwExtFixtures.AllRelay();

        Assert.NotEmpty(rows);
        foreach (var row in rows)
        {
            var outcome = PwExtWireRunner.ChatFromInput(row);

            Assert.Equal(row.Valid, outcome.Ok);
            if (!row.Valid)
                Assert.Equal(row.Error, outcome.Error);
        }
    }

    [Fact]
    public void Relay_PwExtFeatureTable_NamesTheFramesOfTheBunTable()
    {
        var feature = RelayFeatures.PwExt;

        Assert.Equal("pw-ext", feature.Name);
        Assert.Equal("cli-pw-ext-request", feature.Frames["cliRequest"]);
        Assert.Equal("cli-pw-ext-result", feature.Frames["cliResult"]);
        Assert.Equal("cli-pw-ext-cancel", feature.Frames["cliCancel"]);
        Assert.Equal("pw-ext-browser-request", feature.Frames["browserRequest"]);
        Assert.Equal("pw-ext-browser-result", feature.Frames["browserResult"]);
        Assert.Equal("pw-ext-browser-cancel", feature.Frames["browserCancel"]);
        Assert.Equal(["pw-ext-browser-result"], feature.Inbound);
    }
}
