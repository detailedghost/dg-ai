using System.Text.Json;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class JobIntervalsTests
{
    private const string File = "jobs/duration/rows.json";

    public static TheoryData<string> EveryRows => DaemonFixtures.RowNames(File, where: row => row.Text("op") == "parseEvery");

    public static TheoryData<string> DurationRows => DaemonFixtures.RowNames(File, where: row => row.Text("op") == "duration");

    [Theory]
    [MemberData(nameof(EveryRows))]
    public void TryParseEvery_FixtureRow_GivesTheBunValueOrText(string name)
    {
        var row = DaemonFixtures.Row(File, name);

        var ok = JobIntervals.TryParseEvery(row.Text("input")!, row.Text("flag")!, out var milliseconds, out var error);

        AssertRow(row, ok, milliseconds, error);
    }

    [Theory]
    [MemberData(nameof(DurationRows))]
    public void TryDuration_FixtureRow_GivesTheBunValueOrWrappedText(string name)
    {
        var row = DaemonFixtures.Row(File, name);

        var ok = JobIntervals.TryDuration(row.Text("input")!, row.Text("flag")!, row.Text("prefix")!, out var milliseconds, out var error);

        AssertRow(row, ok, milliseconds, error);
    }

    private static void AssertRow(JsonElement row, bool ok, double milliseconds, string? error)
    {
        var expect = row.GetProperty("expect");
        if (expect.TryGetProperty("error", out var text))
        {
            Assert.False(ok);
            Assert.Equal(text.GetString(), error);
            return;
        }
        Assert.True(ok);
        Assert.Equal(expect.GetProperty("value").GetDouble(), milliseconds);
    }

    [Theory]
    [InlineData("0s", "every: interval must be greater than zero, got \"0s\"")]
    [InlineData("1.5h", "every: expected a count and a unit of s, m or h (for example 15m), got \"1.5h\"")]
    [InlineData("5", "every: expected a count and a unit of s, m or h (for example 15m), got \"5\"")]
    [InlineData("-5m", "every: expected a count and a unit of s, m or h (for example 15m), got \"-5m\"")]
    public void TryParseEvery_BadText_GivesTheBunMessage(string input, string expected)
    {
        Assert.False(JobIntervals.TryParseEvery(input, "every", out _, out var error));
        Assert.Equal(expected, error);
    }

    [Theory]
    [InlineData(" 5m ", 300_000)]
    [InlineData("05m", 300_000)]
    [InlineData("30s", 30_000)]
    [InlineData("2h", 7_200_000)]
    public void TryParseEvery_TrimmedOrZeroPaddedCount_GivesMilliseconds(string input, double expected)
    {
        Assert.True(JobIntervals.TryParseEvery(input, "every", out var milliseconds, out _));
        Assert.Equal(expected, milliseconds);
    }

    [Fact]
    public void TryParseEvery_TwentyDigitCount_GivesTheDoubleThatNumberGives()
    {
        Assert.True(JobIntervals.TryParseEvery("12345678901234567890s", "every", out var milliseconds, out _));
        Assert.Equal(1.2345678901234568e22, milliseconds);
    }

    [Fact]
    public void TryParseEvery_DefaultFlagText_NamesTheEveryFlag()
    {
        Assert.False(JobIntervals.TryParseEvery("x", "--every", out _, out var error));
        Assert.Equal("--every: expected a count and a unit of s, m or h (for example 15m), got \"x\"", error);
    }

    [Fact]
    public void TryDuration_BadText_WrapsTheMessageWithThePrefix()
    {
        Assert.False(JobIntervals.TryDuration("0s", "--every", "dg job add", out _, out var error));
        Assert.Equal("dg job add: --every: interval must be greater than zero, got \"0s\"", error);
    }
}
