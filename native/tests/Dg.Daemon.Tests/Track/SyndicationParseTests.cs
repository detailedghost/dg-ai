using System.Text;
using Dg.Daemon.Track;

namespace Dg.Daemon.Tests.Track;

public sealed class SyndicationParseTests
{
    [Fact]
    public void Parse_Rss2_ReadsItemsAndChannelTitle()
    {
        var parsed = SyndicationParse.Parse(Utf8(Rss));

        Assert.True(parsed.IsOk);
        Assert.Equal("Example", parsed.Document!.Title);
        var item = Assert.Single(parsed.Document.Entries);
        Assert.Equal("One", item.Title);
        Assert.Equal("https://example.com/one", item.Link);
        Assert.Equal("urn:one", item.Id);
        Assert.Equal("Wed, 21 Dec 2026 00:00:00 GMT", item.Published);
        Assert.Equal("First body", item.Summary);
    }

    [Fact]
    public void Parse_Atom_PrefersPublishedWhenUpdatedComesFirst()
    {
        var parsed = SyndicationParse.Parse(
            Utf8(
                """
                <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
                <entry><id>urn:a</id><title>A</title>
                <updated>2026-12-22T00:00:00Z</updated>
                <published>2026-12-21T00:00:00Z</published></entry></feed>
                """
            )
        );

        Assert.True(parsed.IsOk, parsed.Error);
        Assert.Equal("2026-12-21T00:00:00Z", Assert.Single(parsed.Document!.Entries).Published);
    }

    [Fact]
    public void Parse_Atom_PrefersTheAlternateLink()
    {
        var parsed = SyndicationParse.Parse(Utf8(Atom));

        Assert.True(parsed.IsOk);
        Assert.Equal("Atom feed", parsed.Document!.Title);
        var item = Assert.Single(parsed.Document.Entries);
        Assert.Equal("urn:alpha", item.Id);
        Assert.Equal("https://example.com/alpha", item.Link);
        Assert.Equal("Alpha", item.Title);
        Assert.Equal("2026-12-21T00:00:00Z", item.Published);
        Assert.Equal("A summary", item.Summary);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not xml")]
    [InlineData("<html><title>nope</title></html>")]
    [InlineData("<rss><channel><item><title>cut")]
    [InlineData("<!DOCTYPE rss [<!ENTITY x \"y\">]><rss version=\"2.0\"><channel></channel></rss>")]
    public void Parse_Malformed_IsAnError(string body)
    {
        var parsed = SyndicationParse.Parse(Utf8(body));

        Assert.False(parsed.IsOk);
        Assert.False(string.IsNullOrWhiteSpace(parsed.Error));
    }

    [Fact]
    public void Parse_DuplicateGuid_KeepsBothEntriesForTheCallerToFold()
    {
        const string xml = """
            <rss version="2.0"><channel>
              <item><title>One</title><guid>same</guid></item>
              <item><title>Again</title><guid>same</guid></item>
            </channel></rss>
            """;

        var parsed = SyndicationParse.Parse(Utf8(xml));

        Assert.True(parsed.IsOk, parsed.Error);
        Assert.Equal(2, parsed.Document!.Entries.Length);
    }

    [Fact]
    public void Parse_UnknownChild_KeepsLaterFieldsAndTheNextItem()
    {
        const string xml = """
            <rss version="2.0"><channel>
              <image><title>Logo</title></image>
              <title>Example</title>
              <item>
                <title>One</title>
                <category>news</category>
                <guid>urn:one</guid>
                <link>https://example.com/one</link>
              </item>
              <item><title>Two</title><category>news</category></item>
              <item><title>Three</title><guid>urn:three</guid></item>
            </channel></rss>
            """;

        var parsed = SyndicationParse.Parse(Utf8(xml));

        Assert.True(parsed.IsOk, parsed.Error);
        Assert.Equal("Example", parsed.Document!.Title);
        Assert.Equal(3, parsed.Document.Entries.Length);
        Assert.Equal("urn:one", parsed.Document.Entries[0].Id);
        Assert.Equal("https://example.com/one", parsed.Document.Entries[0].Link);
        Assert.Equal("Two", parsed.Document.Entries[1].Title);
        Assert.Equal("urn:three", parsed.Document.Entries[2].Id);
    }

    [Fact]
    public void Identity_UsesGuidThenLinkThenHash()
    {
        var feed = new Uri("https://example.com/rss");
        Assert.Equal(
            "urn:one",
            FeedIdentity.Of(
                new SyndicationEntry("urn:one", "https://example.com/one", "T", null, null),
                feed
            )
        );
        Assert.Equal(
            "https://example.com/one",
            FeedIdentity.Of(
                new SyndicationEntry(null, "https://example.com/one", "T", null, null),
                feed
            )
        );
        var hashed = FeedIdentity.Of(new SyndicationEntry(null, null, "T", "today", "body"), feed);
        Assert.StartsWith("sha256:", hashed, StringComparison.Ordinal);
        Assert.Equal(
            hashed,
            FeedIdentity.Of(new SyndicationEntry(null, null, "T", "today", "body"), feed)
        );
        Assert.NotEqual(
            hashed,
            FeedIdentity.Of(new SyndicationEntry(null, null, "Other", "today", "body"), feed)
        );
    }

    [Fact]
    public void Identity_ResolvesARelativeLinkAgainstTheFeed()
    {
        var link = FeedIdentity.Absolute("/one", new Uri("https://example.com/rss"));

        Assert.Equal("https://example.com/one", link);
    }

    private const string Rss = """
        <?xml version="1.0" encoding="UTF-8"?>
        <rss version="2.0">
          <channel>
            <title>Example</title>
            <item>
              <title>One</title>
              <link>https://example.com/one</link>
              <guid isPermaLink="false">urn:one</guid>
              <pubDate>Wed, 21 Dec 2026 00:00:00 GMT</pubDate>
              <description>First body</description>
            </item>
          </channel>
        </rss>
        """;

    private const string Atom = """
        <?xml version="1.0" encoding="utf-8"?>
        <feed xmlns="http://www.w3.org/2005/Atom">
          <title>Atom feed</title>
          <entry>
            <title>Alpha</title>
            <link rel="self" href="https://example.com/alpha/self"/>
            <link rel="alternate" href="https://example.com/alpha"/>
            <id>urn:alpha</id>
            <updated>2026-12-21T00:00:00Z</updated>
            <summary>A summary</summary>
          </entry>
        </feed>
        """;

    private static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);
}

