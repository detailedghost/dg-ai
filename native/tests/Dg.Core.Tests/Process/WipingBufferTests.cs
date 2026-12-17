using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

public sealed class WipingBufferTests
{
    private static byte[] Marker(int length) => [.. Enumerable.Range(0, length).Select(i => (byte)(0xA0 + (i % 0x40)))];

    [Fact]
    public void Write_ThenToArray_ReturnsACopyOfTheBytes()
    {
        var buffer = new WipingBuffer();
        var data = Marker(10);

        Assert.True(buffer.Write(data));
        var copy = buffer.ToArray();
        Array.Clear(copy);

        Assert.Equal(10, buffer.Length);
        Assert.Equal(data, buffer.ToArray());
    }

    [Fact]
    public void Write_PastTheCurrentCapacity_ZeroesTheArrayItReplaces()
    {
        var buffer = new WipingBuffer();
        Assert.True(buffer.Write(Marker(200)));
        var first = buffer.Backing;
        Assert.Contains(first, value => value != 0);

        Assert.True(buffer.Write(Marker(400)));

        Assert.NotSame(first, buffer.Backing);
        Assert.All(first, value => Assert.Equal(0, value));
        Assert.Equal(600, buffer.Length);
        Assert.Equal([.. Marker(200), .. Marker(400)], buffer.ToArray());
    }

    [Fact]
    public void Wipe_ZeroesTheBackingArrayAndRefusesLaterWrites()
    {
        var buffer = new WipingBuffer();
        buffer.Write(Marker(100));
        var backing = buffer.Backing;

        buffer.Wipe();

        Assert.All(backing, value => Assert.Equal(0, value));
        Assert.False(buffer.Write(Marker(5)));
        Assert.Equal(0, buffer.Length);
        Assert.Empty(buffer.ToArray());
    }

    [Fact]
    public void Wipe_OnAnEmptyBuffer_IsHarmless()
    {
        var buffer = new WipingBuffer();

        buffer.Wipe();

        Assert.Empty(buffer.ToArray());
    }
}
