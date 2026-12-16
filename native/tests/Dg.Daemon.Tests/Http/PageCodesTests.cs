namespace Dg.Daemon.Tests.Http;

public sealed class PageCodesTests
{
    private const long Start = 1_000_000;

    [Fact]
    public void Constants_MatchTheBunDefaults()
    {
        Assert.Equal(120_000, PageCodes.SecretIntentTtlMs);
        Assert.Equal(60_000, PageCodes.DefaultTtlMs);
        Assert.Equal(16, PageCodes.DefaultMax);
    }

    [Fact]
    public void Redeem_MintedCode_GivesThePayloadOnceAndNeverAgain()
    {
        var codes = PageCodes.Empty.Mint("code-a", "session-a", Start);

        var (afterFirst, first) = codes.Redeem("code-a", Start);
        var (_, second) = afterFirst.Redeem("code-a", Start);

        Assert.Equal("session-a", first);
        Assert.Null(second);
    }

    [Fact]
    public void Redeem_CodeThatWasNeverMinted_GivesNothing()
    {
        Assert.Null(PageCodes.Empty.Redeem("nope", Start).Payload);
    }

    [Fact]
    public void Redeem_CodeOlderThanTheTimeToLive_GivesNothing()
    {
        var codes = PageCodes.Empty.Mint("code-a", "session-a", Start, ttlMs: 1_000);

        Assert.Null(codes.Redeem("code-a", Start + 1_001).Payload);
    }

    [Theory]
    [InlineData(59_999, true)]
    [InlineData(60_000, false)]
    [InlineData(60_001, false)]
    public void Redeem_DefaultWindow_ExpiresAtExactlySixtySeconds(long elapsed, bool live)
    {
        var codes = PageCodes.Empty.Mint("code-a", "session-a", Start);

        Assert.Equal(live, codes.Redeem("code-a", Start + elapsed).Payload is not null);
    }

    [Fact]
    public void Mint_MoreThanTheCap_DropsTheOldestByInsertionOrder()
    {
        var codes = PageCodes.Empty.Mint("first", "a", Start, max: 2).Mint("second", "b", Start, max: 2).Mint("third", "c", Start, max: 2);

        Assert.Null(codes.Redeem("first", Start).Payload);
        Assert.Equal("b", codes.Redeem("second", Start).Payload);
        Assert.Equal("c", codes.Redeem("third", Start).Payload);
    }

    [Fact]
    public void Mint_SeventeenCodesWithTheDefaultCap_DropsOnlyTheFirst()
    {
        var codes = PageCodes.Empty;
        for (var i = 1; i <= 17; i++)
            codes = codes.Mint($"code-{i}", $"session-{i}", Start);

        Assert.Null(codes.Peek("code-1", Start).Payload);
        Assert.Equal("session-2", codes.Peek("code-2", Start).Payload);
        Assert.Equal("session-17", codes.Peek("code-17", Start).Payload);
    }

    [Fact]
    public void Mint_ExpiredCodesGoBeforeTheCapDropsALiveOne()
    {
        var codes = PageCodes.Empty.Mint("stale", "a", Start, ttlMs: 10, max: 2);
        codes = codes.Mint("live-1", "b", Start + 20, ttlMs: 1_000, max: 2).Mint("live-2", "c", Start + 20, ttlMs: 1_000, max: 2);

        Assert.Equal("b", codes.Peek("live-1", Start + 20).Payload);
        Assert.Equal("c", codes.Peek("live-2", Start + 20).Payload);
    }

    [Fact]
    public void Peek_LiveCode_DoesNotSpendIt()
    {
        var codes = PageCodes.Empty.Mint("code-a", "intent", Start, ttlMs: PageCodes.SecretIntentTtlMs);

        var (afterPeek, peeked) = codes.Peek("code-a", Start);
        var (afterTwice, again) = afterPeek.Peek("code-a", Start);
        var (afterRedeem, redeemed) = afterTwice.Redeem("code-a", Start);

        Assert.Equal("intent", peeked);
        Assert.Equal("intent", again);
        Assert.Equal("intent", redeemed);
        Assert.Null(afterRedeem.Peek("code-a", Start).Payload);
    }

    [Fact]
    public void Peek_ExpiredOrUnknownCode_GivesNothing()
    {
        var codes = PageCodes.Empty.Mint("code-a", "intent", Start, ttlMs: PageCodes.SecretIntentTtlMs);

        Assert.Null(codes.Peek("code-a", Start + PageCodes.SecretIntentTtlMs + 1).Payload);
        Assert.Null(codes.Peek("nope", Start).Payload);
    }

    [Fact]
    public void Redeem_CodeJustInsideTheSecretIntentWindow_StillWorksAndOneMillisecondLaterDoesNot()
    {
        var codes = PageCodes
            .Empty.Mint("live", "x", Start, ttlMs: PageCodes.SecretIntentTtlMs)
            .Mint("late", "y", Start, ttlMs: PageCodes.SecretIntentTtlMs);

        Assert.Equal("x", codes.Redeem("live", Start + PageCodes.SecretIntentTtlMs - 1).Payload);
        Assert.Null(codes.Redeem("late", Start + PageCodes.SecretIntentTtlMs + 1).Payload);
    }

    [Fact]
    public void Mint_DoesNotChangeTheValueItWasCalledOn()
    {
        var empty = PageCodes.Empty;

        _ = empty.Mint("code-a", "a", Start);

        Assert.Null(empty.Peek("code-a", Start).Payload);
    }
}
