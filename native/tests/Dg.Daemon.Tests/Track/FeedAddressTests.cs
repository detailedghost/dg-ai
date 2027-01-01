using System.Net;
using Dg.Daemon.Track;

namespace Dg.Daemon.Tests.Track;

public sealed class FeedAddressTests
{
    [Theory]
    [InlineData("127.0.0.1")]
    [InlineData("10.1.2.3")]
    [InlineData("192.168.1.1")]
    [InlineData("172.16.0.1")]
    [InlineData("169.254.1.1")]
    [InlineData("100.64.0.1")]
    [InlineData("0.0.0.0")]
    [InlineData("255.255.255.255")]
    [InlineData("::1")]
    [InlineData("fe80::1")]
    [InlineData("fd00::1")]
    [InlineData("::ffff:10.0.0.1")]
    [InlineData("ff02::1")]
    [InlineData("64:ff9b::7f00:1")]
    [InlineData("64:ff9b::a00:1")]
    [InlineData("2002:7f00:1::")]
    [InlineData("2002:c0a8:1::")]
    public void IsPrivate_BlocksLocalRanges(string text) =>
        Assert.True(FeedAddresses.IsPrivate(IPAddress.Parse(text)));

    [Theory]
    [InlineData("1.1.1.1")]
    [InlineData("8.8.8.8")]
    [InlineData("2001:4860:4860::8888")]
    public void IsPrivate_AllowsPublicAddresses(string text) =>
        Assert.False(FeedAddresses.IsPrivate(IPAddress.Parse(text)));

    [Fact]
    public void TryCanonical_RejectsHttpAndLoopback()
    {
        Assert.False(FeedUrls.TryCanonical("http://example.com/rss", out _, out var http));
        Assert.Contains("https", http, StringComparison.Ordinal);
        Assert.False(FeedUrls.TryCanonical("https://127.0.0.1/rss", out _, out var loop));
        Assert.Contains("private", loop, StringComparison.Ordinal);
        Assert.True(FeedUrls.TryCanonical("https://Example.com/rss", out var uri, out _));
        Assert.Equal("https://example.com/rss", uri.AbsoluteUri);
        Assert.False(FeedUrls.TryCanonical("https://localhost/rss", out _, out var local));
        Assert.Contains("host", local, StringComparison.Ordinal);
        Assert.False(
            FeedUrls.TryCanonical("https://user:pass@example.com/rss", out _, out var user)
        );
        Assert.Contains("user name", user, StringComparison.Ordinal);
    }
}

