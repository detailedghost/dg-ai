using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class BoundedIdSetTests
{
    [Fact]
    public void Add_NewId_ReturnsTrueOnceAndHoldsIt()
    {
        var set = new BoundedIdSet(3);

        Assert.True(set.Add("a"));
        Assert.False(set.Add("a"));
        Assert.True(set.Contains("a"));
        Assert.Equal(1, set.Count);
    }

    [Fact]
    public void Add_PastTheLimit_EvictsTheOldestIdFirst()
    {
        var set = new BoundedIdSet(2);

        set.Add("a");
        set.Add("b");
        set.Add("c");

        Assert.False(set.Contains("a"));
        Assert.True(set.Contains("b"));
        Assert.True(set.Contains("c"));
        Assert.Equal(2, set.Count);
    }

    [Fact]
    public void Add_AnIdAlreadyHeld_DoesNotRefreshItsPlaceInTheQueue()
    {
        var set = new BoundedIdSet(2);

        set.Add("a");
        set.Add("b");
        set.Add("a");
        set.Add("c");

        Assert.False(set.Contains("a"));
        Assert.True(set.Contains("b"));
    }

    [Fact]
    public void Constructor_InitialIds_AreHeldInOrderAndEvictedBeforeNewOnes()
    {
        var set = new BoundedIdSet(3, ["a", "b", "c"]);

        set.Add("d");

        Assert.False(set.Contains("a"));
        Assert.True(set.Contains("b"));
        Assert.True(set.Contains("d"));
    }
}
