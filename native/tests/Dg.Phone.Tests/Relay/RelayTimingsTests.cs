using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayTimingsTests
{
    [Fact]
    public void BackoffDelay_MidpointUnit_KeepsTheFixedSchedule()
    {
        Assert.Equal(
            [10, 10, 10, 20, 20, 30, 60, 60],
            Enumerable
                .Range(0, 8)
                .Select(attempt => (int)RelayTimings.BackoffDelay(attempt, 0.5).TotalSeconds)
        );
    }

    [Theory]
    [InlineData(0)]
    [InlineData(1)]
    [InlineData(3)]
    [InlineData(6)]
    [InlineData(20)]
    public void BackoffDelay_AnyUnit_StaysWithinTwentyFivePercent(int attempt)
    {
        var baseline = RelayTimings.Backoff[Math.Min(attempt, RelayTimings.Backoff.Length - 1)];
        var low = RelayTimings.BackoffDelay(attempt, 0);
        var high = RelayTimings.BackoffDelay(attempt, 1);
        var mid = RelayTimings.BackoffDelay(attempt, 0.5);

        Assert.Equal(baseline, mid);
        Assert.Equal(baseline * 0.75, low);
        Assert.Equal(baseline * 1.25, high);
        Assert.InRange(RelayTimings.BackoffDelay(attempt, 0.2), low, high);
        Assert.InRange(RelayTimings.BackoffDelay(attempt, 0.8), low, high);
    }

    [Theory]
    [InlineData(double.NaN)]
    [InlineData(double.PositiveInfinity)]
    [InlineData(-1)]
    [InlineData(2)]
    public void ApplyJitter_OutOfRangeUnit_ClampsToTheScheduleBounds(double unit)
    {
        var delay = TimeSpan.FromSeconds(10);
        var jittered = RelayTimings.ApplyJitter(delay, unit);

        Assert.InRange(jittered, delay * 0.75, delay * 1.25);
        if (!double.IsFinite(unit))
            Assert.Equal(delay, jittered);
        else if (unit < 0)
            Assert.Equal(delay * 0.75, jittered);
        else
            Assert.Equal(delay * 1.25, jittered);
    }

    [Fact]
    public void KeepAlive_ProtocolInterval_StaysUnderAOneMinuteIdleTimeout()
    {
        Assert.Equal(TimeSpan.FromSeconds(25), RelayTimings.KeepAlive);
        Assert.True(RelayTimings.KeepAlive < TimeSpan.FromSeconds(60));
        Assert.Equal(256, RelayTimings.OutboundCapacity);
    }
}
