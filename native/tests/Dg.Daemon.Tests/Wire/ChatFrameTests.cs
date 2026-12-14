using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class ChatFrameTests
{
    public static readonly string[] ForwardedTypes =
    [
        "config-set",
        "config-result",
        "history-response",
        "command-invocation",
        "pw-ext-credential-store",
        "manifest-publish",
    ];

    public static TheoryData<string> UnknownKeyRows { get; } =
        new(WireFixtures.Rows("frames").Where(row => row.Category == "unknown-key").Select(row => row.Name));

    public static TheoryData<string> InboundSecretRows { get; } =
        new(
            WireFixtures
                .Rows("frames")
                .Where(row => row.Valid && !row.ParseFails && row.Direction == "inbound" && row.Secrets.Count > 0)
                .Select(row => row.Name)
        );

    public static TheoryData<string> RelaySeamRows { get; } =
        new(
            WireFixtures
                .Rows("frames")
                .Where(row => row.Category == "relay-seam" && row.TextOf("feature") != "pw-ext")
                .Select(row => row.Name)
        );

    public static TheoryData<int> NearLimitDepths { get; } = [4000, 4090, 4096];

    [Fact]
    public void FrameTypes_ChatFormatAndChatFrame_EqualTheSetsTheScriptEmits()
    {
        var frameTypes = Manifest("frameTypes");
        var inboundTypes = Manifest("inboundTypes");

        Assert.True(new HashSet<string>(ChatFormat.FrameTypes).SetEquals(frameTypes));
        Assert.True(new HashSet<string>(ChatFormat.InboundTypes).SetEquals(inboundTypes));
        Assert.True(new HashSet<string>(ChatFrame.FrameTypes).SetEquals(frameTypes));
        Assert.True(new HashSet<string>(ChatFrame.InboundTypes).SetEquals(inboundTypes));
    }

    [Fact]
    public void InboundTypes_AreASubsetOfTheFrameTypes()
    {
        Assert.True(new HashSet<string>(ChatFormat.InboundTypes).IsSubsetOf(ChatFormat.FrameTypes));
    }

    [Theory]
    [MemberData(nameof(UnknownKeyRows))]
    public void Validate_FrameWithAnUnknownKey_PassesAndWritesForwardedMembersBackWithThatKey(string name)
    {
        var row = WireFixtures.Row("frames", name);
        var frame = row.Parsed();
        Assert.NotNull(frame);

        var result = ChatFrame.Validate(frame);

        Assert.True(result.IsOk, $"{name}: {result.Error}");
        var forwarded = row.Json.At("forwarded");
        Assert.NotEmpty(forwarded.Properties);
        foreach (var member in forwarded.Properties)
        {
            var held = result.Value.Member(member.Key);
            Assert.NotNull(held);
            Assert.Equal(member.Value.AsString(), WireFixtures.Text(held));
            Assert.Contains("x-unknown", member.Value.AsString(), StringComparison.Ordinal);
        }
    }

    [Fact]
    public void UnknownKeyFixtures_CoverEveryForwardedOrStoredMember()
    {
        var types = WireFixtures.Rows("frames").Where(row => row.Category == "unknown-key").Select(row => row.Type).ToHashSet();

        Assert.All(ForwardedTypes, type => Assert.Contains(type, types));
    }

    [Theory]
    [MemberData(nameof(InboundSecretRows))]
    public void Validate_InboundFrameWithToken_PrintsNoTokenAndKeepsItForTheCheck(string name)
    {
        var row = WireFixtures.Row("frames", name);
        var frame = row.Parsed();
        Assert.NotNull(frame);

        var result = ChatFrame.Validate(frame);

        Assert.True(result.IsOk, $"{name}: {result.Error}");
        Assert.NotNull(result.Value.Token);
        Assert.Equal(frame.Text("token"), result.Value.Token.Reveal());
        foreach (var secret in row.Secrets)
        {
            Assert.DoesNotContain(secret, result.Value.ToString(), StringComparison.Ordinal);
            Assert.DoesNotContain(secret, result.ToString(), StringComparison.Ordinal);
        }
    }

    [Theory]
    [MemberData(nameof(RelaySeamRows))]
    public void RelayWire_RelayFrameType_IsNotARelayFrameYetAndChatFrameRefusesIt(string name)
    {
        var row = WireFixtures.Row("frames", name);
        var frame = row.Parsed();
        Assert.NotNull(frame);
        var type = frame.Text("type");

        var arm = RelayWire.Validate(type, frame, "chat frame");

        Assert.False(arm.IsOk);
        Assert.Equal("not a relay frame", arm.Error);
        Assert.False(RelayWire.IsInbound(type));
        Assert.False(ChatFrame.Validate(frame).IsOk);
        Assert.False(row.Valid);
    }

    [Fact]
    public void RelayWire_HandFrameType_IsNotARelayFrame()
    {
        foreach (var type in ChatFormat.FrameTypes)
        {
            var arm = RelayWire.Validate(type, JsJson.Parse("{}"u8), "chat frame");

            Assert.False(arm.IsOk);
            Assert.Equal("not a relay frame", arm.Error);
        }
    }

    [Theory]
    [MemberData(nameof(NearLimitDepths))]
    public void Validate_FrameNestedNearTheParseLimit_ReturnsAWireResultAndNeverCrashes(int depth)
    {
        var text = NestedCommandInvocation(depth);
        WireResult<ValidatedFrame>? result = null;
        Exception? thrown = null;

        var thread = new Thread(
            () =>
            {
                try
                {
                    var frame = JsJson.Parse(Encoding.UTF8.GetBytes(text));
                    result = ChatFrame.Validate(frame);
                }
                catch (Exception exception)
                {
                    thrown = exception;
                }
            },
            maxStackSize: 256 * 1024
        );
        thread.Start();
        thread.Join();

        Assert.Null(thrown);
        Assert.NotNull(result);
        Assert.True(result.Value.IsOk || result.Value.Error is not null);
    }

    [Theory]
    [MemberData(nameof(NearLimitDepths))]
    public void JsJson_DeeplyNestedArray_CountsAndWritesTheSameBytesOnASmallStack(int depth)
    {
        var text = string.Concat(Enumerable.Repeat("[", depth)) + string.Concat(Enumerable.Repeat("]", depth));
        long counted = 0;
        long written = 0;
        Exception? thrown = null;

        var thread = new Thread(
            () =>
            {
                try
                {
                    var value = JsJson.Parse(Encoding.UTF8.GetBytes(text));
                    counted = JsJson.ByteCount(value);
                    written = JsJson.Stringify(value).Length;
                }
                catch (Exception exception)
                {
                    thrown = exception;
                }
            },
            maxStackSize: 256 * 1024
        );
        thread.Start();
        thread.Join();

        Assert.Null(thrown);
        Assert.Equal(Encoding.UTF8.GetByteCount(text), counted);
        Assert.Equal(counted, written);
    }

    private static string NestedCommandInvocation(int depth)
    {
        var levels = depth - 1;
        var builder = new StringBuilder(
            "{\"type\":\"command-invocation\",\"sessionId\":\"s\",\"protocolVersion\":1,\"token\":\"t\",\"commandLabel\":\"x\",\"params\":"
        );
        for (var i = 0; i < levels - 1; i++)
            builder.Append("{\"a\":");
        builder.Append("{}");
        for (var i = 0; i < levels - 1; i++)
            builder.Append('}');
        builder.Append('}');
        return builder.ToString();
    }

    private static IEnumerable<string> Manifest(string key) => WireFixtures.Manifest.List(key).Select(item => item.AsString());

    [Fact]
    public void ReadCredentialStore_ValidFrame_ReturnsTypedFieldsAndKeepsMetaWhole()
    {
        var row = WireFixtures.Row("frames", "valid-pw-ext-credential-store");

        var result = ChatFrame.ReadCredentialStore(row.Parsed());

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("r-1", result.Value.RequestId);
        Assert.Equal("example.org", result.Value.Site);
        Assert.Equal("login", result.Value.Name);
        Assert.Equal("pw-secret-value-81c2", result.Value.Value.Reveal());
        Assert.Equal("example", result.Value.Meta.Properties[0].Value.AsString());
    }

    [Fact]
    public void ReadCredentialStore_LoneSurrogateValue_KeepsTheUnitWithoutReplacement()
    {
        var text = """{"type":"pw-ext-credential-store","sessionId":"s","protocolVersion":1,"token":"t","requestId":"r","site":"example.org","name":"login","value":"\ud800","meta":{}}""";

        var result = ChatFrame.ReadCredentialStore(JsJson.Parse(Encoding.UTF8.GetBytes(text)));

        Assert.True(result.IsOk, result.Error);
        Assert.Equal("\ud800", result.Value.Value.Reveal());
    }

    [Fact]
    public void ReadCredentialStore_OtherFrameType_Fails()
    {
        var row = WireFixtures.Row("frames", "valid-pw-ext-credential-read");

        Assert.False(ChatFrame.ReadCredentialStore(row.Parsed()).IsOk);
    }

    [Fact]
    public void ReadCredentialStore_ToStringOfRecordAndResult_PrintsNoSecret()
    {
        var row = WireFixtures.Row("frames", "valid-pw-ext-credential-store");

        var result = ChatFrame.ReadCredentialStore(row.Parsed());

        foreach (var printed in new[] { result.Value.ToString(), result.ToString(), result.Value.Value.ToString() })
        {
            Assert.DoesNotContain("pw-secret-value-81c2", printed, StringComparison.Ordinal);
            Assert.DoesNotContain("tok-pw-ext-credential-store-7f3a9c", printed, StringComparison.Ordinal);
        }
    }
}
