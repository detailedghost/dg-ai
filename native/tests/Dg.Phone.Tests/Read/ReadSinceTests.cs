using Dg.Phone.Read;

namespace Dg.Phone.Tests.Read;

public sealed class ReadSinceTests
{
    private const long Now = 1_800_000_000;

    [Theory]
    [InlineData("30s", Now - 30)]
    [InlineData("30m", Now - 1_800)]
    [InlineData("2h", Now - 7_200)]
    [InlineData("1d", Now - 86_400)]
    [InlineData("2027-01-15", Now - 28_800)]
    [InlineData("2027-01-15T09:30", Now + 5_400)]
    [InlineData("2027-01-15 09:30:15Z", 1_800_005_415)]
    [InlineData("2027-01-15T09:30-05:00", 1_800_023_400)]
    [InlineData("2027-01-15T07:58:20.000Z", Now - 100)]
    [InlineData("2027-01-15T07:58:19.5Z", Now - 100)]
    [InlineData("2027-01-15T07:58:20.001+00:00", Now - 99)]
    public void Since_DurationOrZonedTime_GivesUnixSeconds(string text, long expected) => Assert.Equal(expected, ReadArgs.Since(text, Now));

    [Theory]
    [InlineData("yesterday")]
    [InlineData("1969-12-31")]
    [InlineData("2027-02-29")]
    [InlineData("2027-01-15T07:00+15:00")]
    [InlineData("2027-01-15T07:60Z")]
    [InlineData("１d")]
    [InlineData("5m\n")]
    [InlineData("2027-01-15T07:58.5Z")]
    public void Since_BadText_FailsWithTheBunMessage(string text)
    {
        var failure = Assert.Throws<ReadFailure>(() => ReadArgs.Since(text, Now));
        Assert.Equal($"--since must be an ISO time like 2026-12-30T09:00Z or a duration like 30m, 2h or 1d, got \"{text}\"", failure.Message);
    }
}
