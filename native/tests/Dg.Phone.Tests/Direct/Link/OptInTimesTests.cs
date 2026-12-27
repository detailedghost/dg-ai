using Dg.Phone.Direct.Link;

namespace Dg.Phone.Tests.Direct.Link;

public sealed class OptInTimesTests
{
    private readonly OptInTimes _times = new();

    [Theory]
    [InlineData(99, true)]
    [InlineData(100, false)]
    [InlineData(101, false)]
    public void IsEarlier_NotedNpub_ComparesWithItsFirstNote(long createdAt, bool expected)
    {
        _times.Note(new HashSet<string> { "a" }, 100);
        _times.Note(new HashSet<string> { "a", "b" }, 200);

        Assert.Equal(expected, _times.IsEarlier("a", createdAt));
    }

    [Fact]
    public void IsEarlier_OptInIsNotNotedYet_IsTrue()
    {
        _times.Note(new HashSet<string> { "b" }, 100);

        Assert.True(_times.IsEarlier("a", 150));
    }

    [Fact]
    public void IsEarlier_NpubLeftAndCameBack_ComparesWithTheLastOptIn()
    {
        _times.Note(new HashSet<string> { "a" }, 100);
        _times.Note(new HashSet<string>(), 200);
        _times.Note(new HashSet<string> { "a" }, 300);

        Assert.True(_times.IsEarlier("a", 299));
        Assert.False(_times.IsEarlier("a", 300));
    }
}
