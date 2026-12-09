using Dg.Phone.Hook;

namespace Dg.Phone.Tests.Hook;

public sealed class OnMessageRetryTests
{
    private const string File = "hook/retry.json";

    [Fact]
    public void Constants_MatchTheBunHook()
    {
        using var document = PhoneFixtures.Load(File);
        var root = document.RootElement;

        Assert.Equal(OnMessageRetry.MaxAttempts, root.GetProperty("maxAttempts").GetInt32());
        Assert.Equal(OnMessageRetry.DefaultTimeoutSeconds, root.GetProperty("defaultTimeoutSeconds").GetDouble());
    }

    [Fact]
    public void DelayMs_EveryAttempt_MatchesTheBunBackoff()
    {
        using var document = PhoneFixtures.Load(File);

        var delays = document.RootElement.GetProperty("delaysMs").EnumerateArray().ToArray();

        Assert.NotEmpty(delays);
        for (var attempt = 0; attempt < delays.Length; attempt++)
            Assert.Equal(delays[attempt].GetInt64(), OnMessageRetry.DelayMs(attempt));
    }

    [Fact]
    public void TryParseTimeoutSeconds_AcceptedValues_AgreeWithBunAndEverythingElseGoesToBun()
    {
        using var document = PhoneFixtures.Load(File);
        var accepted = 0;

        foreach (var row in document.RootElement.GetProperty("timeouts").EnumerateArray())
        {
            var value = row.GetProperty("value").GetString();
            var taken = OnMessageRetry.TryParseTimeoutSeconds(value, out var seconds);
            if (!taken)
                continue;
            accepted++;
            Assert.Equal(row.GetProperty("seconds").GetDouble(), seconds);
        }

        Assert.True(accepted >= 5);
    }

    [Theory]
    [InlineData("0")]
    [InlineData("-1")]
    [InlineData("")]
    [InlineData(" 5 ")]
    [InlineData("1e2")]
    [InlineData("0x10")]
    [InlineData("5.")]
    [InlineData(".5")]
    [InlineData("+5")]
    [InlineData("Infinity")]
    [InlineData("1.2.3")]
    public void TryParseTimeoutSeconds_FormOutsideThePlainDecimalGrammar_IsLeftToBun(string value)
    {
        Assert.False(OnMessageRetry.TryParseTimeoutSeconds(value, out _));
    }

    [Theory]
    [InlineData("2147484")]
    [InlineData("4294968")]
    [InlineData("99999999999999999999")]
    public void TryParseTimeoutSeconds_MoreThanATimerCanWait_IsLeftToBun(string value)
    {
        Assert.False(OnMessageRetry.TryParseTimeoutSeconds(value, out _));
    }

    [Fact]
    public void TryParseTimeoutSeconds_DigitStringTooLongForADouble_IsLeftToBun()
    {
        Assert.False(OnMessageRetry.TryParseTimeoutSeconds(new string('9', 400), out _));
    }

    [Fact]
    public void TimeoutMs_LargestAcceptedSeconds_FitsAnInt32()
    {
        Assert.True(OnMessageRetry.TimeoutMs(OnMessageRetry.MaxTimeoutSeconds) <= int.MaxValue);
    }

    [Theory]
    [InlineData(30, 30_000)]
    [InlineData(0.5, 500)]
    [InlineData(7.25, 7_250)]
    [InlineData(0.0005, 1)]
    public void TimeoutMs_Seconds_RoundsLikeMathRound(double seconds, long expected)
    {
        Assert.Equal(expected, OnMessageRetry.TimeoutMs(seconds));
    }
}
