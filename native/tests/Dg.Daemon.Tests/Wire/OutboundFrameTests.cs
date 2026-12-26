using System.Text;
using System.Text.Json;
using System.Text.Json.Serialization.Metadata;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class OutboundFrameTests
{
    public static readonly string[] OutboundTypes =
    [
        "ack",
        "agent-message",
        "progress",
        "command-result",
        "manifest-publish",
        "session-list",
        "session-pending",
        "session-closed",
        "session-disconnected",
        "history-response",
        "error",
        "config-result",
        "overwatch-state",
        "overwatch-open",
        "pw-ext-credential-stored",
        "pw-ext-credential-value",
        "phi-sites",
    ];

    public static TheoryData<string> OutboundRows { get; } =
        new(WireFixtures.Rows("frames").Where(IsOutboundValid).Select(row => row.Name));

    public static TheoryData<string> SecretOutboundRows { get; } =
        new(WireFixtures.Rows("frames").Where(row => IsOutboundValid(row) && row.Secrets.Count > 0).Select(row => row.Name));

    private static bool IsOutboundValid(WireRow row) =>
        row.Valid && row.Direction == "outbound" && row.Category is null or "outbound" && !row.ParseFails;

    [Fact]
    public void OutboundFixtures_EveryOutboundHandFrameType_HasAValidFixture()
    {
        var covered = WireFixtures.Rows("frames").Where(IsOutboundValid).Select(row => row.Type).ToHashSet();

        Assert.All(OutboundTypes, type => Assert.Contains(type, covered));
    }

    [Fact]
    public void OutboundFixtures_SecretMembers_AreCoveredBySessionPendingAndCredentialValue()
    {
        var types = WireFixtures.Rows("frames").Where(row => IsOutboundValid(row) && row.Secrets.Count > 0).Select(row => row.Type).ToHashSet();

        Assert.Contains("session-pending", types);
        Assert.Contains("pw-ext-credential-value", types);
    }

    [Theory]
    [MemberData(nameof(OutboundRows))]
    public void WireJsonContext_OutboundFixture_RoundTripsToJsonEqualText(string name)
    {
        var row = WireFixtures.Row("frames", name);
        var text = row.InputText();

        var (written, _) = Cycle(row.Type!, text);

        var expected = JsJson.Parse(Encoding.UTF8.GetBytes(text));
        var actual = JsJson.Parse(Encoding.UTF8.GetBytes(written));
        Assert.True(WireFixtures.Same(expected, actual), $"{name}: wrote {written}");
    }

    [Theory]
    [MemberData(nameof(SecretOutboundRows))]
    public void OutboundRecord_WithSecretMember_PrintsNoSecret(string name)
    {
        var row = WireFixtures.Row("frames", name);

        var (written, record) = Cycle(row.Type!, row.InputText());

        var printed = record.ToString() ?? string.Empty;
        foreach (var secret in row.Secrets)
        {
            Assert.DoesNotContain(secret, printed, StringComparison.Ordinal);
            Assert.Contains(secret, written, StringComparison.Ordinal);
        }
    }

    [Theory]
    [MemberData(nameof(SecretOutboundRows))]
    public void WireResult_HoldingASecretRecord_PrintsNoSecret(string name)
    {
        var row = WireFixtures.Row("frames", name);
        var (_, record) = Cycle(row.Type!, row.InputText());

        var printed = WireResult<object>.Ok(record).ToString();

        foreach (var secret in row.Secrets)
            Assert.DoesNotContain(secret, printed, StringComparison.Ordinal);
    }

    [Fact]
    public void WireJsonContext_CredentialValueWithLoneSurrogate_WritesTheTextJsonStringifyWrites()
    {
        var frame = new PwExtCredentialValueFrame
        {
            SessionId = "s",
            RequestId = "r",
            Ok = true,
            Value = new Dg.Core.Credentials.Secret("a\ud800b\udc00"),
        };

        var written = JsonSerializer.Serialize(frame, WireJsonContext.Default.PwExtCredentialValueFrame);

        Assert.Contains("\"value\":\"a\\ud800b\\udc00\"", written, StringComparison.Ordinal);
        var back = JsonSerializer.Deserialize(written, WireJsonContext.Default.PwExtCredentialValueFrame);
        Assert.Equal("a\ud800b\udc00", back!.Value!.Reveal());
    }

    private static (string Written, object Record) Cycle(string type, string text) =>
        type switch
        {
            "ack" => Cycle(text, WireJsonContext.Default.AckFrame),
            "agent-message" => Cycle(text, WireJsonContext.Default.AgentMessageFrame),
            "progress" => Cycle(text, WireJsonContext.Default.ProgressFrame),
            "command-result" => Cycle(text, WireJsonContext.Default.CommandResultFrame),
            "manifest-publish" => Cycle(text, WireJsonContext.Default.ManifestPublishFrame),
            "session-list" => Cycle(text, WireJsonContext.Default.SessionListFrame),
            "session-pending" => Cycle(text, WireJsonContext.Default.SessionPendingFrame),
            "session-closed" => Cycle(text, WireJsonContext.Default.SessionClosedFrame),
            "session-disconnected" => Cycle(text, WireJsonContext.Default.SessionDisconnectedFrame),
            "history-response" => Cycle(text, WireJsonContext.Default.HistoryResponseFrame),
            "error" => Cycle(text, WireJsonContext.Default.ErrorFrame),
            "config-result" => Cycle(text, WireJsonContext.Default.ConfigResultFrame),
            "overwatch-state" => Cycle(text, WireJsonContext.Default.OverwatchStateFrame),
            "overwatch-open" => Cycle(text, WireJsonContext.Default.OverwatchOpenFrame),
            "pw-ext-credential-stored" => Cycle(text, WireJsonContext.Default.PwExtCredentialStoredFrame),
            "pw-ext-credential-value" => Cycle(text, WireJsonContext.Default.PwExtCredentialValueFrame),
            "phi-sites" => Cycle(text, WireJsonContext.Default.PhiSitesFrame),
            _ => throw new InvalidOperationException($"{type} is not an outbound hand frame type"),
        };

    private static (string Written, object Record) Cycle<T>(string text, JsonTypeInfo<T> info)
        where T : class
    {
        var record = JsonSerializer.Deserialize(text, info) ?? throw new InvalidOperationException("the fixture read as null");
        return (JsonSerializer.Serialize(record, info), record);
    }
}
