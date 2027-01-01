using Dg.Phone.Direct.Link;

namespace Dg.Phone.Tests.Direct.Link;

public sealed class InboundOfferRateTests
{
    [Fact]
    public void TryTake_EleventhOfferOfOneContactInOneMinute_IsRefusedAndAnotherContactIsNot()
    {
        var rate = new InboundOfferRate();
        for (var i = 0; i < RateWindow.MinuteCap; i++)
            Assert.True(rate.TryTake("npub1a", 100));

        Assert.False(rate.TryTake("npub1a", 120));
        Assert.True(rate.TryTake("npub1b", 120));
        Assert.True(rate.TryTake("npub1a", 160));
    }

    [Fact]
    public void TryTake_ThirtyOneOffersInOneHour_IsRefused()
    {
        var rate = new InboundOfferRate();
        var taken = 0;
        for (var minute = 0; minute < 6; minute++)
        {
            for (var i = 0; i < RateWindow.MinuteCap; i++)
            {
                if (rate.TryTake("npub1a", 1000 + minute * 61))
                    taken++;
            }
        }

        Assert.Equal(RateWindow.HourCap, taken);
    }

    [Fact]
    public void TryTake_NewContact_ForgetsTheContactsThatWereIdleForOneHour()
    {
        var rate = new InboundOfferRate();
        rate.TryTake("npub1a", 1000);
        rate.TryTake("npub1b", 2000);

        rate.TryTake("npub1c", 1000 + 60 * 60);

        Assert.Equal(2, rate.Count);
    }

    [Fact]
    public void TryTake_ManyThreads_NeverAdmitsMoreThanTheMinuteCap()
    {
        var rate = new InboundOfferRate();
        var taken = 0;

        Parallel.For(
            0,
            200,
            _ =>
            {
                if (rate.TryTake("npub1a", 100))
                    Interlocked.Increment(ref taken);
            }
        );

        Assert.Equal(RateWindow.MinuteCap, taken);
    }
}
