using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class LivenessTests
{
    [Fact]
    public void DelayMs_EveryFixtureRow_MatchesLivenessDelayMs()
    {
        using var document = PhoneFixtures.Load("relay/liveness.json");
        List<string> mismatches = [];
        var rows = 0;

        foreach (var row in document.RootElement.GetProperty("rows").EnumerateArray())
        {
            rows++;
            var random = row.GetProperty("random").GetDouble();
            var min = row.GetProperty("min").GetInt64();
            var max = row.GetProperty("max").GetInt64();
            var expected = row.GetProperty("delay").GetInt64();
            var actual = Liveness.DelayMs(random, min, max);
            if (actual != expected)
                mismatches.Add(
                    $"random {random} in {min}..{max}: expected {expected}, got {actual}"
                );
        }

        Assert.True(rows > 20);
        Assert.Empty(mismatches);
    }

    [Fact]
    public void DelayMs_Endpoints_LandOnTheBounds()
    {
        Assert.Equal(120_000, Liveness.DelayMs(0, 120_000, 300_000));
        Assert.Equal(210_000, Liveness.DelayMs(0.5, 120_000, 300_000));
        Assert.Equal(300_000, Liveness.DelayMs(1, 120_000, 300_000));
        Assert.Equal(120_000, Liveness.DelayMs(-2, 120_000, 300_000));
        Assert.Equal(300_000, Liveness.DelayMs(4, 120_000, 300_000));
    }

    [Fact]
    public async Task WaitForIdAsync_IdAlreadyHeld_ReturnsTrueWithoutSleeping()
    {
        var time = new ManualTime();

        var found = await Liveness.WaitForIdAsync(
            id => id == "here",
            "here",
            0,
            time,
            TestContext.Current.CancellationToken
        );

        Assert.True(found);
        Assert.Empty(time.Pending());
    }

    [Fact]
    public async Task WaitForIdAsync_NoWait_ReturnsFalseWithoutSleeping()
    {
        var time = new ManualTime();

        var found = await Liveness.WaitForIdAsync(
            _ => false,
            "missing",
            0,
            time,
            TestContext.Current.CancellationToken
        );

        Assert.False(found);
        Assert.Empty(time.Pending());
    }

    [Theory]
    [InlineData(10, new[] { 10 })]
    [InlineData(25, new[] { 10, 10, 10 })]
    public async Task WaitForIdAsync_NeverAppears_SleepsInTenMillisecondStepsUntilTheBound(
        long waitMs,
        int[] expected
    )
    {
        var time = new ManualTime();
        var wait = Liveness
            .WaitForIdAsync(
                _ => false,
                "missing",
                waitMs,
                time,
                TestContext.Current.CancellationToken
            )
            .AsTask();

        var steps = await time.DriveAsync(wait);

        Assert.False(await wait);
        Assert.Equal(expected, steps.Select(step => (int)step.TotalMilliseconds));
    }

    [Fact]
    public async Task WaitForIdAsync_IdAppearsAfterTwoSleeps_ReturnsTrueAndStops()
    {
        var time = new ManualTime();
        HashSet<string> seen = [];
        var wait = Liveness
            .WaitForIdAsync(seen.Contains, "late", 50, time, TestContext.Current.CancellationToken)
            .AsTask();
        var step = TimeSpan.FromMilliseconds(10);

        await time.WaitForTimerAsync(step);
        time.Advance(step);
        await time.WaitForTimerAsync(step);
        seen.Add("late");
        time.Advance(step);

        Assert.True(
            await wait.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)
        );
        Assert.Empty(time.Pending());
    }
}
