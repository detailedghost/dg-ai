using Dg.Phone.Files;

namespace Dg.Phone.Tests.Files;

public sealed class DailyStartsTests
{
    private const long Day = 24 * 60 * 60;
    private const long At = 1_800_000_000;

    private static DailyStarts Full(string key)
    {
        var starts = new DailyStarts();
        for (var i = 0; i < FileRequestHandler.DailyRequestCap; i++)
            Assert.True(starts.TryStart(key, At + i));
        return starts;
    }

    [Fact]
    public void TryStart_PastTheCap_IsRefused()
    {
        var starts = Full("alice");

        Assert.False(starts.TryStart("alice", At + 100));
    }

    [Fact]
    public void TryStart_AnotherKey_HasItsOwnCount()
    {
        var starts = Full("alice");

        Assert.True(starts.TryStart("bob", At + 100));
    }

    [Fact]
    public void TryStart_StartsOlderThanADay_StopCounting()
    {
        var starts = Full("alice");
        var later = At + Day + FileRequestHandler.DailyRequestCap;

        for (var i = 0; i < FileRequestHandler.DailyRequestCap; i++)
            Assert.True(starts.TryStart("alice", later));
        Assert.False(starts.TryStart("alice", later));
    }

    [Fact]
    public void TryStart_StartExactlyADayOld_NoLongerCounts()
    {
        var starts = new DailyStarts();
        Assert.True(starts.TryStart("alice", At));
        for (var i = 1; i < FileRequestHandler.DailyRequestCap; i++)
            Assert.True(starts.TryStart("alice", At + 10));

        Assert.False(starts.TryStart("alice", At + 11));
        Assert.True(starts.TryStart("alice", At + Day));
    }

    [Fact]
    public void TryStart_Refused_DoesNotCountTheRefusal()
    {
        var starts = new DailyStarts();
        for (var i = 0; i < FileRequestHandler.DailyRequestCap; i++)
            Assert.True(starts.TryStart("alice", At));
        for (var i = 0; i < FileRequestHandler.DailyRequestCap; i++)
            Assert.False(starts.TryStart("alice", At + Day - 1));

        Assert.True(starts.TryStart("alice", At + Day));
    }
}
