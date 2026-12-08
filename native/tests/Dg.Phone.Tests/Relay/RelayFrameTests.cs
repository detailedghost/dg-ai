using System.Text;
using System.Text.Json;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayFrameTests
{
    private static readonly KeyEntry Key = TestKeys.New();

    private static bool Parse(string json, out RelayFrame frame) =>
        RelayFrame.TryParse(Encoding.UTF8.GetBytes(json), out frame);

    [Fact]
    public void TryParse_EventFrame_ReadsTheSubscriptionIdAndTheEvent()
    {
        var wrap = TestKeys.Wrap(Key, "hello", 1_800_000_000);

        var parsed = Parse($"[\"EVENT\",\"sub:3\",{NostrJson.Serialize(wrap)}]", out var frame);

        Assert.True(parsed);
        Assert.Equal(FrameKind.Event, frame.Kind);
        Assert.Equal("sub:3", frame.Id);
        Assert.Equal(wrap.Id, frame.Event!.Id);
        Assert.Equal(wrap.Content, frame.Event.Content);
    }

    [Fact]
    public void TryParse_Eose_ReadsTheSubscriptionId()
    {
        Assert.True(Parse("""["EOSE","sub:1"]""", out var frame));

        Assert.Equal(FrameKind.Eose, frame.Kind);
        Assert.Equal("sub:1", frame.Id);
    }

    [Theory]
    [InlineData("""["OK","abc",true,""]""", true, "")]
    [InlineData("""["OK","abc",false,"blocked: nope"]""", false, "blocked: nope")]
    [InlineData("""["OK","abc",true]""", true, "")]
    public void TryParse_Ok_ReadsTheAcceptFlagAndReason(string json, bool accepted, string reason)
    {
        Assert.True(Parse(json, out var frame));

        Assert.Equal(FrameKind.Ok, frame.Kind);
        Assert.Equal("abc", frame.Id);
        Assert.Equal(accepted, frame.Accepted);
        Assert.Equal(reason, frame.Reason);
    }

    [Theory]
    [InlineData("""["CLOSED","sub:2","auth-required: sign in"]""", "auth-required: sign in")]
    [InlineData("""["CLOSED","sub:2"]""", "")]
    public void TryParse_Closed_ReadsTheReason(string json, string reason)
    {
        Assert.True(Parse(json, out var frame));

        Assert.Equal(FrameKind.Closed, frame.Kind);
        Assert.Equal("sub:2", frame.Id);
        Assert.Equal(reason, frame.Reason);
    }

    [Theory]
    [InlineData("""["NOTICE","slow down"]""")]
    [InlineData("""["AUTH","challenge"]""")]
    [InlineData("""["COUNT","x",{"count":1}]""")]
    public void TryParse_OtherKnownLabels_ParseAsUnknown(string json)
    {
        Assert.True(Parse(json, out var frame));

        Assert.Equal(FrameKind.Unknown, frame.Kind);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not json")]
    [InlineData("{}")]
    [InlineData("[]")]
    [InlineData("[1]")]
    [InlineData("""["EVENT"]""")]
    [InlineData("""["EVENT","sub:1"]""")]
    [InlineData("""["EVENT","sub:1",5]""")]
    [InlineData("""["EVENT","sub:1",{"kind":1}]""")]
    [InlineData("""["EOSE"]""")]
    [InlineData("""["OK","abc"]""")]
    [InlineData("""["OK","abc","yes"]""")]
    [InlineData("""["CLOSED"]""")]
    public void TryParse_MalformedFrame_ReturnsFalse(string json) =>
        Assert.False(Parse(json, out _));

    [Theory]
    [InlineData("""["EOSE","\ud800"]""")]
    [InlineData("""["OK","\udc00",true,"x"]""")]
    [InlineData("""["CLOSED","\ud800"]""")]
    [InlineData("""["EVENT","\ud800",{"id":"a"}]""")]
    [InlineData(
        """["EVENT","s",{"id":"a","pubkey":"b","created_at":1,"kind":1,"tags":[],"content":"\ud800"}]"""
    )]
    public void TryParse_UnpairedSurrogateEscape_ReturnsFalseWithoutThrowing(string json) =>
        Assert.False(Parse(json, out _));

    [Fact]
    public void TryParse_InvalidUtf8InAString_ReturnsFalseWithoutThrowing() =>
        Assert.False(RelayFrame.TryParse([.. "[\"EOSE\",\""u8, 0xFF, .. "\"]"u8], out _));

    [Theory]
    [InlineData("""["OK","abc",true,"\ud800"]""", true)]
    [InlineData("""["OK","abc",false,"\udc00"]""", false)]
    public void TryParse_OkWithUnpairedSurrogateReason_KeepsTheFlagAndReplacesTheReason(
        string json,
        bool accepted
    )
    {
        Assert.True(Parse(json, out var frame));

        Assert.Equal(FrameKind.Ok, frame.Kind);
        Assert.Equal(accepted, frame.Accepted);
        Assert.Equal("\uFFFD", frame.Reason);
    }

    [Fact]
    public void TryParse_ClosedWithUnpairedSurrogateReason_KeepsTheIdAndReplacesTheReason()
    {
        Assert.True(Parse("""["CLOSED","s","\ud800"]""", out var frame));

        Assert.Equal(FrameKind.Closed, frame.Kind);
        Assert.Equal("s", frame.Id);
        Assert.Equal("\uFFFD", frame.Reason);
    }

    [Fact]
    public void Req_Filter_WritesTheThreeElementArray() =>
        Assert.Equal(
            """["REQ","sub:7",{"kinds":[1059],"#p":["aa"],"since":9}]""",
            Encoding.UTF8.GetString(
                RelayFrame.Req(
                    "sub:7",
                    new RelayFilter
                    {
                        Kinds = [1059],
                        PTags = ["aa"],
                        Since = 9,
                    }
                )
            )
        );

    [Fact]
    public void Close_SubscriptionId_WritesTheTwoElementArray() =>
        Assert.Equal("""["CLOSE","sub:7"]""", Encoding.UTF8.GetString(RelayFrame.Close("sub:7")));

    [Fact]
    public void Publish_SignedEvent_WrapsItsSerializedFormInTheEventArray()
    {
        var wrap = TestKeys.Wrap(Key, "hello", 1_800_000_000);

        var frame = Encoding.UTF8.GetString(RelayFrame.Publish(wrap));

        Assert.Equal($"[\"EVENT\",{NostrJson.Serialize(wrap)}]", frame);
        using var document = JsonDocument.Parse(frame);
        Assert.Equal(wrap.Id, document.RootElement[1].GetProperty("id").GetString());
    }

    [Fact]
    public void Req_IdLookup_MatchesTheDummyPingShape() =>
        Assert.Equal(
            $$"""["REQ","<forced-ping>:1",{"ids":["{{new string('a', 64)}}"],"limit":1}]""",
            Encoding.UTF8.GetString(RelayFrame.Req("<forced-ping>:1", RelayFrame.PingFilter))
        );
}
