using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class SeenTests
{
    private static string[] Ids(int from, int count)
    {
        var ids = new string[count];
        for (var i = 0; i < count; i++)
            ids[i] = $"id{from + i}";
        return ids;
    }

    [Fact]
    public void Remember_NewIds_AppendsThemAndMovesTheCursor()
    {
        var seen = new Seen(10, ["a"]).Remember(20, ["b", "c"]);

        Assert.Equal(20, seen.Cursor);
        Assert.Equal(["a", "b", "c"], seen.Ids);
    }

    [Fact]
    public void Remember_PastTheLimit_KeepsTheLatestIds()
    {
        var seen = new Seen(0, Ids(0, Seen.IdLimit)).Remember(1, ["new1", "new2"]);

        Assert.Equal(Seen.IdLimit, seen.Ids.Count);
        Assert.Equal("id2", seen.Ids[0]);
        Assert.Equal("new2", seen.Ids[^1]);
    }

    [Fact]
    public void Merge_CaughtUpCursorBehindALiveOne_KeepsTheLiveCursor()
    {
        var merged = Seen.Merge(new Seen(100, ["a"]), new Seen(150, ["b"]));

        Assert.Equal(150, merged.Cursor);
        Assert.Equal(["a", "b"], merged.Ids);
    }

    [Fact]
    public void Merge_CaughtUpCursorAheadOfTheCurrentOne_TakesTheCaughtUpCursor() =>
        Assert.Equal(200, Seen.Merge(new Seen(200, []), new Seen(150, [])).Cursor);

    [Fact]
    public void Merge_SharedIds_AreHeldOnceInTheCaughtUpOrder()
    {
        var merged = Seen.Merge(new Seen(1, ["a", "b"]), new Seen(1, ["b", "c"]));

        Assert.Equal(["a", "b", "c"], merged.Ids);
    }

    [Fact]
    public void Merge_PastTheLimit_KeepsTheLatestIdsAndSoTheCurrentOnesLast()
    {
        var merged = Seen.Merge(new Seen(1, Ids(0, 6_000)), new Seen(1, Ids(6_000, 6_000)));

        Assert.Equal(Seen.IdLimit, merged.Ids.Count);
        Assert.Equal("id2000", merged.Ids[0]);
        Assert.Equal("id11999", merged.Ids[^1]);
    }
}
