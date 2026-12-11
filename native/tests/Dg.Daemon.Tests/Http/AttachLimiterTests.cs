namespace Dg.Daemon.Tests.Http;

public sealed class AttachLimiterTests
{
    private static (AttachLimiter Limiter, bool Last) Exhaust(string key, long now, int hits = AttachLimiter.Limit)
    {
        var limiter = AttachLimiter.Empty;
        var last = true;
        for (var i = 0; i < hits; i++)
            (limiter, last) = limiter.Allow(key, now);
        return (limiter, last);
    }

    [Fact]
    public void Constants_MatchTheBunWindowAndLimit()
    {
        Assert.Equal(60_000, AttachLimiter.WindowMs);
        Assert.Equal(30, AttachLimiter.Limit);
    }

    [Fact]
    public void Allow_AfterTheLimitInsideTheWindow_Refuses()
    {
        var (limiter, last) = Exhaust("a", 1_000);

        Assert.True(last);
        Assert.False(limiter.Allow("a", 1_000).Allowed);
    }

    [Fact]
    public void Allow_OnceTheWindowSlidesPastOldHits_AllowsAgain()
    {
        var (limiter, _) = Exhaust("a", 1_000);

        Assert.False(limiter.Allow("a", 1_000).Allowed);
        Assert.True(limiter.Allow("a", 1_000 + AttachLimiter.WindowMs + 1).Allowed);
    }

    [Theory]
    [InlineData(59_999, false)]
    [InlineData(60_000, true)]
    public void Allow_HitOlderThanTheWindowStopsCounting_AtExactlyOneWindow(long later, bool allowed)
    {
        var (limiter, _) = Exhaust("a", 1_000);

        Assert.Equal(allowed, limiter.Allow("a", 1_000 + later).Allowed);
    }

    [Fact]
    public void Allow_CountsEachKeyOnItsOwn()
    {
        var (limiter, _) = Exhaust("a", 1_000);

        Assert.False(limiter.Allow("a", 1_000).Allowed);
        Assert.True(limiter.Allow("b", 1_000).Allowed);
    }

    [Fact]
    public void Allow_RefusedHit_IsNotRecorded()
    {
        var (limiter, _) = Exhaust("a", 1_000);
        var (afterRefusals, first) = limiter.Allow("a", 30_000);
        (afterRefusals, var second) = afterRefusals.Allow("a", 30_000);
        Assert.False(first);
        Assert.False(second);

        for (var i = 0; i < AttachLimiter.Limit; i++)
        {
            (afterRefusals, var allowed) = afterRefusals.Allow("a", 61_001);
            Assert.True(allowed);
        }
    }
}
