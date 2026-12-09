using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayListsTests
{
    [Fact]
    public void Same_EqualListsInTheSameOrder_IsTrue()
    {
        Assert.True(RelayLists.Same(["wss://a", "wss://b"], ["wss://a", "wss://b"]));
        Assert.True(RelayLists.Same([], []));
    }

    [Theory]
    [InlineData("wss://b", "wss://a")]
    [InlineData("wss://a", "WSS://A")]
    public void Same_DifferentOrderOrCase_IsFalse(string first, string second)
    {
        Assert.False(RelayLists.Same(["wss://a", "wss://b"], [first, second]));
    }

    [Fact]
    public void Same_DifferentLengths_IsFalse()
    {
        Assert.False(RelayLists.Same(["wss://a"], ["wss://a", "wss://b"]));
        Assert.False(RelayLists.Same(["wss://a", "wss://b"], ["wss://a"]));
    }

    [Fact]
    public void Contains_ExactMatchOnly()
    {
        Assert.True(RelayLists.Contains(["wss://a", "wss://b"], "wss://b"));
        Assert.False(RelayLists.Contains(["wss://a", "wss://b"], "WSS://B"));
        Assert.False(RelayLists.Contains([], "wss://a"));
    }
}
