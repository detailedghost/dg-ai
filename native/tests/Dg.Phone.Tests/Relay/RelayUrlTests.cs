using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayUrlTests
{
    [Theory]
    [InlineData("wss://relay.damus.io", "wss://relay.damus.io")]
    [InlineData("wss://Relay.Damus.IO/", "wss://relay.damus.io")]
    [InlineData("relay.damus.io", "wss://relay.damus.io")]
    [InlineData("https://x.example:443//a//b/", "wss://x.example/a/b")]
    [InlineData("ws://127.0.0.1:7777/", "ws://127.0.0.1:7777")]
    [InlineData("http://127.0.0.1:7777/", "ws://127.0.0.1:7777")]
    [InlineData("ws://localhost:7777/", "ws://localhost:7777")]
    [InlineData("http://LOCALHOST:80", "ws://localhost")]
    [InlineData("ws://[::1]:7777/", "ws://[::1]:7777")]
    [InlineData("http://[::1]:7777/", "ws://[::1]:7777")]
    [InlineData("wss://x.example?b=1&a=2#frag", "wss://x.example?a=2&b=1")]
    public void Normalize_Url_ReturnsTheCanonicalKey(string url, string expected) =>
        Assert.Equal(expected, RelayUrl.Normalize(url));

    [Theory]
    [InlineData("")]
    [InlineData("wss://")]
    [InlineData("ftp://relay.example")]
    [InlineData("not a url")]
    [InlineData("ws://relay.example")]
    [InlineData("http://x.example:80")]
    [InlineData("ws://192.168.1.10:7777")]
    [InlineData("http://relay.primal.net")]
    public void Normalize_UnusableUrl_ReturnsNull(string url) =>
        Assert.Null(RelayUrl.Normalize(url));
}
