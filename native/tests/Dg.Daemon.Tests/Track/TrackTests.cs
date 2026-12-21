using System.Net;
using System.Text;
using Dg.Core.Json;
using Dg.Core.Output;
using Dg.Daemon.Jobs;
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

        Assert.Equal(2, parsed.Document!.Entries.Length);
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
    }
}

public sealed class FeedHttpClientTests
{
    [Fact]
    public async Task Get_SendsValidatorsAndStopsAt304()
    {
        var handler = new ScriptHandler(_ => Xml("ok"));
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            "\"abc\"",
            "Wed, 21 Dec 2026 00:00:00 GMT",
            TestContext.Current.CancellationToken
        );

        Assert.Equal("dg-track/1", handler.Agents.Single());
        Assert.Equal("\"abc\"", handler.Etags.Single());
        Assert.Equal("Wed, 21 Dec 2026 00:00:00 GMT", handler.Modified.Single());
        handler.Next = _ => new HttpResponseMessage(System.Net.HttpStatusCode.NotModified);
        var again = await client.GetAsync(
            new Uri("https://example.com/rss"),
            "\"abc\"",
            null,
            TestContext.Current.CancellationToken
        );
        Assert.True(again.IsNotModified);
        Assert.Equal("\"abc\"", again.Etag);
        Assert.Null(response.Error);
    }

    [Fact]
    public async Task Get_RefusesAPrivateAddressBeforeTheRequest()
    {
        var handler = new ScriptHandler(_ => Xml("nope"));
        using var client = Client(handler, "example.com", IPAddress.Parse("10.0.0.1"));

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Contains("private", response.Error, StringComparison.Ordinal);
        Assert.Empty(handler.Agents);
    }

    [Fact]
    public async Task Get_RefusesAnHttpRedirectAndAFourthHop()
    {
        var hops = 0;
        var handler = new ScriptHandler(_ =>
        {
            hops++;
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.Redirect);
            response.Headers.Location =
                hops == 1
                    ? new Uri("http://example.com/next")
                    : new Uri($"https://example.com/{hops}");
            return response;
        });
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var http = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Contains("https", http.Error, StringComparison.Ordinal);
        handler.Next = request =>
        {
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.Redirect);
            response.Headers.Location = new Uri(
                $"https://example.com/{request.RequestUri!.AbsolutePath.Length + 1}"
            );
            return response;
        };
        var many = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );
        Assert.Equal("too many redirects", many.Error);
    }

    [Fact]
    public async Task Get_StopsWhenTheBodyPassesTwoMebibytes()
    {
        var handler = new ScriptHandler(_ =>
        {
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.OK);
            response.Content = new ByteArrayContent(new byte[TrackLimits.MaxBodyBytes + 1]);
            return response;
        });
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Equal("response exceeded 2 MiB", response.Error);
    }

    [Fact]
    public async Task Get_MapsACancelledClientTimeout()
    {
        var handler = new ScriptHandler(_ =>
            throw new InvalidOperationException("the handler should wait")
        );
        handler.Delay = true;
        using var client = new FeedHttpClient(
            handler,
            new FixedAddresses("example.com", IPAddress.Parse("1.1.1.1")),
            TimeSpan.FromMilliseconds(200)
        );

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Equal("timed out", response.Error);
    }

    [Fact]
    public void Limits_MatchTheFeedWatcherCaps()
    {
        Assert.Equal(2 * 1024 * 1024, TrackLimits.MaxBodyBytes);
        Assert.Equal(3, TrackLimits.MaxRedirects);
        Assert.Equal(TimeSpan.FromSeconds(10), TrackLimits.ConnectTimeout);
        Assert.Equal(TimeSpan.FromSeconds(20), TrackLimits.TotalTimeout);
        Assert.Equal(300, TrackLimits.MinIntervalSeconds);
    }

    private static FeedHttpClient Client(ScriptHandler handler, string host, IPAddress address) =>
        new(handler, new FixedAddresses(host, address), TimeSpan.FromSeconds(5));

    private static HttpResponseMessage Xml(string body)
    {
        var response = new HttpResponseMessage(System.Net.HttpStatusCode.OK);
        response.Content = new StringContent(body);
        response.Headers.TryAddWithoutValidation("ETag", "\"abc\"");
        return response;
    }

    private sealed class FixedAddresses(string host, IPAddress address) : IFeedAddresses
    {
        public Task<(IPAddress[] Addresses, string? Error)> ResolveAsync(
            string name,
            CancellationToken cancellationToken
        ) =>
            Task.FromResult(
                name == host ? (new[] { address }, (string?)null) : ([], "no such host")
            );
    }

    private sealed class ScriptHandler : HttpMessageHandler
    {
        public ScriptHandler(Func<HttpRequestMessage, HttpResponseMessage> next) => Next = next;

        public Func<HttpRequestMessage, HttpResponseMessage> Next { get; set; }

        public bool Delay { get; set; }

        public List<string?> Agents { get; } = [];

        public List<string?> Etags { get; } = [];

        public List<string?> Modified { get; } = [];

        protected override async Task<HttpResponseMessage> SendAsync(
            HttpRequestMessage request,
            CancellationToken cancellationToken
        )
        {
            Agents.Add(request.Headers.UserAgent.ToString());
            Etags.Add(
                request.Headers.TryGetValues("If-None-Match", out var etag) ? etag.First() : null
            );
            Modified.Add(
                request.Headers.TryGetValues("If-Modified-Since", out var modified)
                    ? modified.First()
                    : null
            );
            if (Delay)
            {
                await Task.Delay(Timeout.Infinite, cancellationToken).ConfigureAwait(false);
            }
            return Next(request);
        }
    }
}

public sealed class TrackCommandTests
{
    private static readonly DateTimeOffset Start = new(2026, 12, 21, 12, 0, 0, TimeSpan.Zero);

    [Fact]
    public async Task AddListRemove_RoundTripsTheFeedAndMergesTheSameUrl()
    {
        using var harness = new Harness();

        Assert.Equal(
            0,
            await harness.Run("add", "https://example.com/rss", "--name", "Example", "--json")
        );
        Assert.Contains("\"id\":\"t1\"", harness.Out, StringComparison.Ordinal);
        Assert.Equal(
            0,
            await harness.Run(
                "add",
                "https://example.com/rss",
                "--to",
                "sentinel",
                "--every",
                "15m",
                "--json"
            )
        );
        Assert.Contains("\"added\":false", harness.Out, StringComparison.Ordinal);
        Assert.Equal("sentinel", harness.Jobs.Added.Single().Notify);
        Assert.Equal("15m", harness.Jobs.Added.Single().Every);
        Assert.Contains("--items", harness.Jobs.Added.Single().Argv);
        Assert.Equal(0, await harness.Run("list", "--json"));
        Assert.Contains("\"seen\":0", harness.Out, StringComparison.Ordinal);
        Assert.Contains("sentinel", harness.Out, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("remove", "t1", "--json"));
        Assert.Contains("\"removed\":true", harness.Out, StringComparison.Ordinal);
        Assert.Equal(["track-t1"], harness.Jobs.Removed);
        Assert.Equal(0, await harness.Run("list"));
        Assert.Contains("no feeds", harness.Out, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_BaselinesThenDedupsRssAtomAndA304()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        Assert.Equal(0, await harness.Run("add", "https://example.com/atom"));
        harness.Http.Body = (url, _, _) =>
            url.AbsolutePath.EndsWith("/atom", StringComparison.Ordinal)
                ? Atom("urn:a", "Alpha")
                : Rss("urn:1", "One");

        Assert.Equal(0, await harness.Run("check", "--json"));
        Assert.Contains("\"count\":1", harness.Out, StringComparison.Ordinal);
        Assert.DoesNotContain("\"new\":[{", harness.Out, StringComparison.Ordinal);

        harness.Http.Body = (url, _, _) =>
            url.AbsolutePath.EndsWith("/atom", StringComparison.Ordinal)
                ? Atom("urn:a", "Alpha")
                : Rss("urn:1", "One", "urn:2", "Two");
        harness.Now = Start.AddMinutes(6);
        Assert.Equal(0, await harness.Run("check", "t1", "--items"));
        var parsed = FeedParse.ParseFeedLines(harness.Out);
        Assert.True(parsed.IsOk, parsed.Error);
        var item = Assert.Single(parsed.Value);
        Assert.Equal("urn:2", item.Fingerprint);
        Assert.Equal("Two", item.Title);
        Assert.Equal("https://example.com/two", item.Url);

        harness.Http.Body = (_, etag, modified) =>
        {
            Assert.Equal("\"v1\"", etag);
            Assert.Equal("Wed, 21 Dec 2026 00:00:00 GMT", modified);
            return new FeedResponse(
                304,
                new Uri("https://example.com/rss"),
                "\"v1\"",
                "Wed, 21 Dec 2026 00:00:00 GMT",
                null,
                null
            );
        };
        Assert.Equal(0, await harness.Run("check", "t1", "--items"));
        Assert.Equal("", harness.Out);
    }

    [Fact]
    public async Task Check_MalformedFeedDoesNotClearSeenAndARepeatIsNotNew()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check", "t1"));
        harness.Http.Body = (_, _, _) =>
            new FeedResponse(
                200,
                new Uri("https://example.com/rss"),
                null,
                null,
                Encoding.UTF8.GetBytes("<html>nope</html>"),
                null
            );
        Assert.Equal(0, await harness.Run("check", "t1", "--json"));
        Assert.Contains("not an RSS 2.0 or Atom feed", harness.Out, StringComparison.Ordinal);
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check", "t1", "--items"));
        Assert.Equal("", harness.Out);
    }

    [Fact]
    public async Task Check_SkipsAFeedThatIsNotDueUnlessForced()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");
        Assert.Equal(0, await harness.Run("check"));
        Assert.Equal(1, harness.Http.Calls);
        Assert.Equal(0, await harness.Run("check"));
        Assert.Equal(1, harness.Http.Calls);
        Assert.Contains("not due", harness.Out, StringComparison.Ordinal);
        Assert.Equal(0, await harness.Run("check", "--force"));
        Assert.Equal(2, harness.Http.Calls);
    }

    [Fact]
    public async Task Check_DryRunWritesNothing()
    {
        using var harness = new Harness();
        Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));
        var before = File.ReadAllBytes(Path.Combine(harness.Home, "state", "track.json"));
        harness.Http.Body = (_, _, _) => Rss("urn:1", "One");

        Assert.Equal(0, await harness.Run("check", "--dry-run", "--json"));

        Assert.Contains("\"dry_run\":true", harness.Out, StringComparison.Ordinal);
        Assert.Equal(before, File.ReadAllBytes(Path.Combine(harness.Home, "state", "track.json")));
    }

    [Theory]
    [InlineData("add", "http://example.com/rss")]
    [InlineData("add", "https://example.com/rss", "--every", "4m")]
    [InlineData("remove", "missing")]
    public async Task UsageAndUnknownFeed_ExitOne(params string[] args)
    {
        using var harness = new Harness();
        if (args[0] == "remove")
            Assert.Equal(0, await harness.Run("add", "https://example.com/rss"));

        var code = await harness.Run(args);

        Assert.Equal(1, code);
        Assert.Contains("dg track:", harness.Err, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_LockHeld_ExitsTwo()
    {
        using var harness = new Harness();
        var directory = Path.Combine(harness.Home, "state");
        Directory.CreateDirectory(directory);
        await using var held = new FileStream(
            Path.Combine(directory, "track.lock"),
            FileMode.OpenOrCreate,
            FileAccess.ReadWrite,
            FileShare.None
        );

        var code = await harness.Run("check");

        Assert.Equal(2, code);
        Assert.Contains("lock", harness.Err, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Check_NewerStateVersion_ExitsOneAndLeavesTheFile()
    {
        using var harness = new Harness();
        var directory = Path.Combine(harness.Home, "state");
        Directory.CreateDirectory(directory);
        var path = Path.Combine(directory, "track.json");
        await File.WriteAllTextAsync(
            path,
            """{"version":2,"feeds":[]}""" + "\n",
            TestContext.Current.CancellationToken
        );

        var code = await harness.Run("list");

        Assert.Equal(1, code);
        Assert.Contains("version 2", harness.Err, StringComparison.Ordinal);
        Assert.Contains(
            "\"version\":2",
            await File.ReadAllTextAsync(path, TestContext.Current.CancellationToken),
            StringComparison.Ordinal
        );
    }

    [Fact]
    public void TryAcquire_ReturnsNullWhenTheLockIsHeld()
    {
        var directory = Directory.CreateTempSubdirectory("dg-track-lock-").FullName;
        try
        {
            var path = Path.Combine(directory, "track.lock");
            using var held = TrackLock.TryAcquire(path, TimeSpan.Zero);
            Assert.NotNull(held);
            Assert.Null(TrackLock.TryAcquire(path, TimeSpan.FromMilliseconds(120)));
        }
        finally
        {
            Directory.Delete(directory, true);
        }
    }

    private static FeedResponse Rss(
        string id,
        string title,
        string? extraId = null,
        string? extraTitle = null
    )
    {
        var extra = extraId is null
            ? ""
            : $"<item><title>{extraTitle}</title><link>https://example.com/two</link><guid>{extraId}</guid></item>";
        var xml = $"""
            <rss version="2.0"><channel><title>Example</title>
            <item><title>{title}</title><link>https://example.com/one</link><guid>{id}</guid><pubDate>Wed, 21 Dec 2026 00:00:00 GMT</pubDate></item>
            {extra}
            </channel></rss>
            """;
        return new FeedResponse(
            200,
            new Uri("https://example.com/rss"),
            "\"v1\"",
            "Wed, 21 Dec 2026 00:00:00 GMT",
            Encoding.UTF8.GetBytes(xml),
            null
        );
    }

    private static FeedResponse Atom(string id, string title)
    {
        var xml = $"""
            <feed xmlns="http://www.w3.org/2005/Atom"><title>Atom</title>
            <entry><title>{title}</title><id>{id}</id><link rel="alternate" href="https://example.com/alpha"/><updated>2026-12-21T00:00:00Z</updated></entry>
            </feed>
            """;
        return new FeedResponse(
            200,
            new Uri("https://example.com/atom"),
            "\"atom\"",
            null,
            Encoding.UTF8.GetBytes(xml),
            null
        );
    }

    private sealed class Harness : IDisposable
    {
        private readonly MemoryStream _out = new();
        private readonly MemoryStream _err = new();

        public Harness()
        {
            Home = Directory.CreateTempSubdirectory("dg-track-").FullName;
            Http = new ScriptedFeed();
            Jobs = new RecordingScheduler();
        }

        public string Home { get; }

        public ScriptedFeed Http { get; }

        public RecordingScheduler Jobs { get; }

        public DateTimeOffset Now { get; set; } = Start;

        public string Out => Encoding.UTF8.GetString(_out.ToArray());

        public string Err => Encoding.UTF8.GetString(_err.ToArray());

        public async Task<int> Run(params string[] args)
        {
            _out.SetLength(0);
            _out.Position = 0;
            _err.SetLength(0);
            _err.Position = 0;
            var command = new TrackCommand(
                new Dictionary<string, string?> { ["DG_HOME"] = Home, ["HOME"] = Home },
                new OutputWriter(_out),
                new OutputWriter(_err),
                Http,
                Jobs,
                () => Now
            );
            return await command.RunAsync(args, TestContext.Current.CancellationToken);
        }

        public void Dispose()
        {
            try
            {
                Directory.Delete(Home, true);
            }
            catch (IOException) { }
        }
    }

    private sealed class ScriptedFeed : IFeedTransport
    {
        public int Calls { get; private set; }

        public Func<Uri, string?, string?, FeedResponse> Body { get; set; } =
            (_, _, _) =>
                new FeedResponse(
                    200,
                    null,
                    null,
                    null,
                    Encoding.UTF8.GetBytes("<rss version=\"2.0\"><channel></channel></rss>"),
                    null
                );

        public Task<FeedResponse> GetAsync(
            Uri url,
            string? etag,
            string? lastModified,
            CancellationToken cancellationToken
        )
        {
            Calls++;
            return Task.FromResult(Body(url, etag, lastModified));
        }
    }

    private sealed class RecordingScheduler : ITrackScheduler
    {
        public List<TrackJobSpec> Added { get; } = [];

        public List<string> Removed { get; } = [];

        public TrackJobOutcome AddResult { get; set; } = TrackJobOutcome.Done();

        public Task<TrackJobOutcome> AddAsync(
            TrackJobSpec spec,
            CancellationToken cancellationToken
        )
        {
            Added.Add(spec);
            return Task.FromResult(AddResult);
        }

        public Task<TrackJobOutcome> RemoveAsync(string name, CancellationToken cancellationToken)
        {
            Removed.Add(name);
            return Task.FromResult(TrackJobOutcome.Done());
        }
    }
}
