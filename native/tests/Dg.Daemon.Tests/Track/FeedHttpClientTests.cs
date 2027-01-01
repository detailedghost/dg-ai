using System.Net;
using Dg.Daemon.Track;

namespace Dg.Daemon.Tests.Track;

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
        Assert.True(response.IsOk);
        Assert.NotNull(response.Body);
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
    public async Task Get_RefusesAnHttpRedirect()
    {
        var handler = new ScriptHandler(_ =>
        {
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.Redirect);
            response.Headers.Location = new Uri("http://example.com/next");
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
    }

    [Fact]
    public async Task Get_RefusesAFourthRedirect()
    {
        var handler = new ScriptHandler(request =>
        {
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.Redirect);
            response.Headers.Location = new Uri(
                $"https://example.com/{request.RequestUri!.AbsolutePath.Length + 1}"
            );
            return response;
        });
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var many = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Equal("too many redirects", many.Error);
        Assert.Equal(4, handler.Agents.Count);
    }

    [Fact]
    public async Task Get_RefusesAnHttpsRedirectToAPrivateAddress()
    {
        var handler = new ScriptHandler(_ =>
        {
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.Redirect);
            response.Headers.Location = new Uri("https://127.0.0.1/rss");
            return response;
        });
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Contains("private", response.Error, StringComparison.Ordinal);
        Assert.Single(handler.Agents);
    }

    [Fact]
    public async Task Get_AcceptsA203Body()
    {
        var handler = new ScriptHandler(_ =>
        {
            var response = new HttpResponseMessage(
                System.Net.HttpStatusCode.NonAuthoritativeInformation
            );
            response.Content = new StringContent("<rss/>");
            return response;
        });
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.True(response.IsOk);
        Assert.Equal(203, response.Status);
        Assert.NotNull(response.Body);
    }

    [Fact]
    public void DefaultHandler_DoesNotUseAProxy()
    {
        using var handler = FeedHttpClient.DefaultHandler(
            new FixedAddresses("example.com", IPAddress.Parse("1.1.1.1"))
        );

        Assert.False(handler.UseProxy);
        Assert.False(handler.AllowAutoRedirect);
    }

    [Fact]
    public async Task Get_RefusesAnHttpUrlBeforeCallingItARedirect()
    {
        var handler = new ScriptHandler(_ => Xml("nope"));
        using var client = Client(handler, "example.com", IPAddress.Parse("1.1.1.1"));

        var response = await client.GetAsync(
            new Uri("http://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Equal("the feed url must be https", response.Error);
        Assert.Empty(handler.Agents);
    }

    [Fact]
    public async Task Get_AppliesTheTimeoutAcrossRedirects()
    {
        var handler = new ScriptHandler(_ =>
        {
            var response = new HttpResponseMessage(System.Net.HttpStatusCode.Redirect);
            response.Headers.Location = new Uri("https://example.com/next");
            return response;
        });
        handler.Pause = TimeSpan.FromMilliseconds(80);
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
    public async Task Connect_RefusesAReboundPrivateAddress()
    {
        var addresses = new SequenceAddresses(
            "example.com",
            IPAddress.Parse("1.1.1.1"),
            IPAddress.Parse("127.0.0.1")
        );
        using var client = new FeedHttpClient(addresses);

        var response = await client.GetAsync(
            new Uri("https://example.com/rss"),
            null,
            null,
            TestContext.Current.CancellationToken
        );

        Assert.Contains("private", response.Error, StringComparison.Ordinal);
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
        Assert.Equal(2_000, TrackLimits.SeenCap);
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

    private sealed class SequenceAddresses(string host, params IPAddress[] answers) : IFeedAddresses
    {
        private int _next;

        public Task<(IPAddress[] Addresses, string? Error)> ResolveAsync(
            string name,
            CancellationToken cancellationToken
        )
        {
            if (name != host)
                return Task.FromResult<(IPAddress[], string?)>(([], "no such host"));
            var address = answers[Math.Min(_next, answers.Length - 1)];
            _next++;
            return Task.FromResult<(IPAddress[], string?)>(([address], null));
        }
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

        public TimeSpan Pause { get; set; }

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
            if (Pause > TimeSpan.Zero)
            {
                await Task.Delay(Pause, cancellationToken).ConfigureAwait(false);
            }
            return Next(request);
        }
    }
}

