using System.Text;
using Dg.Core.Credentials;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class ChatFormatSocketsTests
{
    private static readonly Secret Good = new("capability-token");

    [Fact]
    public void AuthorizeFrame_WithTheHeldToken_Passes()
    {
        Assert.Null(ChatFormat.AuthorizeFrame("user-message", "s-1", new Secret("capability-token"), Good));
    }

    [Fact]
    public void AuthorizeFrame_WithAnotherTokenOrNoCapability_RefusesWithTheNotAuthorizedText()
    {
        const string text = "session s-1 is not authorized for this frame";

        Assert.Equal(text, ChatFormat.AuthorizeFrame("user-message", "s-1", new Secret("other"), Good));
        Assert.Equal(text, ChatFormat.AuthorizeFrame("user-message", "s-1", new Secret("other"), null));
        Assert.Equal(text, ChatFormat.AuthorizeFrame("user-message", "s-1", new Secret("capability-token-and-more"), Good));
    }

    [Fact]
    public void AuthorizeFrame_WithoutAToken_NamesTheFrameType()
    {
        Assert.Equal("chat frame \"ack\" carries no token to authorize against", ChatFormat.AuthorizeFrame("ack", "s-1", null, Good));
    }

    [Fact]
    public void HistoryItemCost_AddsTheArraySeparatorByte() => Assert.Equal(43, ChatFormat.HistoryItemCost(42));

    [Fact]
    public void FitHistoryPage_KeepsTheNewestItemsThatFitUnderThePayloadCap()
    {
        var items = new[] { 700_000L, 700_000L, 300_000L, 100_000L };

        var page = ChatFormat.FitHistoryPage(items, 200, static bytes => bytes);

        Assert.Equal([300_000L, 100_000L], page);
    }

    [Fact]
    public void FitHistoryPage_CountsTheOverheadAndStopsAtTheFirstItemThatDoesNotFit()
    {
        var items = new[] { 10L, 20L, ChatFormat.MaxPayloadBytes - 50L, 30L };

        var page = ChatFormat.FitHistoryPage(items, 50, static bytes => bytes);

        Assert.Equal([30L], page);
    }

    [Fact]
    public void FitHistoryPage_WithNoItems_ReturnsAnEmptyPage() =>
        Assert.Empty(ChatFormat.FitHistoryPage(Array.Empty<long>(), 10, static bytes => bytes));

    [Theory]
    [InlineData("hello @reviewer please look", "reviewer")]
    [InlineData("@a-b_c and @reviewer", "reviewer")]
    [InlineData("mail me@reviewer.example", "reviewer")]
    [InlineData("@unknown only", null)]
    [InlineData("no mention", null)]
    [InlineData("@-reviewer", null)]
    public void SubagentMention_Resolve_FindsTheFirstKnownNameLikeTheBunPattern(string body, string? expected)
    {
        Assert.Equal(expected, Dg.Daemon.Sockets.SubagentMention.Resolve(body, ["reviewer", "a-b_c0"]));
    }

    [Fact]
    public void SubagentMention_Resolve_WithNoKnownNames_ResolvesNothing() =>
        Assert.Null(Dg.Daemon.Sockets.SubagentMention.Resolve("@reviewer", []));

    [Fact]
    public void SubagentMention_Resolve_CutsANameAtOneHundredTwentyEightCharacters()
    {
        var long128 = new string('a', 128);
        var body = $"@{long128}b";

        Assert.Equal(long128, Dg.Daemon.Sockets.SubagentMention.Resolve(body, [long128]));
        Assert.Null(Dg.Daemon.Sockets.SubagentMention.Resolve(body, [long128 + "b"]));
    }

    [Fact]
    public void ConnectHandshake_ToString_PrintsNoTokenAndNoVerbs()
    {
        var text = new ConnectHandshake("s-1", Good, 1, "1.0", ["snapshot"]).ToString();

        Assert.DoesNotContain("capability-token", text, StringComparison.Ordinal);
        Assert.Contains("s-1", text, StringComparison.Ordinal);
    }

    [Fact]
    public void HistoryOverhead_MatchesTheBunEmptyResponseBytes()
    {
        var expected = Encoding.UTF8.GetByteCount("{\"sessionId\":\"abc\",\"protocolVersion\":1,\"type\":\"history-response\",\"messages\":[]}");

        Assert.Equal(expected, Dg.Daemon.Sockets.SocketFrames.HistoryOverheadBytes("abc"));
    }
}
