using System.Net;

namespace Dg.Daemon.Track;

public sealed record FeedResponse(
    int Status,
    Uri? FinalUrl,
    string? Etag,
    string? LastModified,
    byte[]? Body,
    string? Error
)
{
    public bool IsNotModified => Error is null && Status == 304;

    public bool IsOk => Error is null && Status == 200;

    public static FeedResponse Fail(string error) => new(0, null, null, null, null, error);
}

public interface IFeedTransport
{
    Task<FeedResponse> GetAsync(
        Uri url,
        string? etag,
        string? lastModified,
        CancellationToken cancellationToken
    );
}

public sealed class FeedHttpClient : IFeedTransport, IDisposable
{
    private readonly HttpClient _client;
    private readonly IFeedAddresses _addresses;

    public FeedHttpClient()
        : this(DefaultHandler(), new DnsFeedAddresses(), TrackLimits.TotalTimeout) { }

    public FeedHttpClient(HttpMessageHandler handler, IFeedAddresses addresses, TimeSpan timeout)
    {
        ArgumentNullException.ThrowIfNull(handler);
        ArgumentNullException.ThrowIfNull(addresses);
        _addresses = addresses;
        _client = new HttpClient(handler, disposeHandler: true) { Timeout = timeout };
    }

    public async Task<FeedResponse> GetAsync(
        Uri url,
        string? etag,
        string? lastModified,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(url);
        var current = url;
        for (var hop = 0; hop <= TrackLimits.MaxRedirects; hop++)
        {
            if (FeedUrls.Guard(current) is { } blocked)
                return FeedResponse.Fail(blocked);
            if (
                await GuardAddressAsync(current, cancellationToken).ConfigureAwait(false) is
                { } address
            )
                return FeedResponse.Fail(address);
            HttpResponseMessage response;
            try
            {
                using var request = new HttpRequestMessage(HttpMethod.Get, current);
                request.Headers.TryAddWithoutValidation("User-Agent", TrackLimits.UserAgent);
                request.Headers.TryAddWithoutValidation(
                    "Accept",
                    "application/rss+xml, application/atom+xml, application/xml, text/xml;q=0.9, */*;q=0.1"
                );
                if (!string.IsNullOrEmpty(etag))
                    request.Headers.TryAddWithoutValidation("If-None-Match", etag);
                if (!string.IsNullOrEmpty(lastModified))
                    request.Headers.TryAddWithoutValidation("If-Modified-Since", lastModified);
                response = await _client
                    .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellationToken)
                    .ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                return FeedResponse.Fail("timed out");
            }
            catch (HttpRequestException ex)
            {
                return FeedResponse.Fail(ex.Message);
            }
            using (response)
            {
                if (IsRedirect(response.StatusCode))
                {
                    if (hop == TrackLimits.MaxRedirects)
                        return FeedResponse.Fail("too many redirects");
                    if (response.Headers.Location is not { } location)
                        return FeedResponse.Fail("redirect has no location");
                    current = location.IsAbsoluteUri ? location : new Uri(current, location);
                    etag = null;
                    lastModified = null;
                    continue;
                }
                var status = (int)response.StatusCode;
                var responseEtag = Header(response, "ETag");
                var responseModified = Header(response, "Last-Modified");
                if (status == 304)
                    return new FeedResponse(
                        304,
                        current,
                        responseEtag ?? etag,
                        responseModified ?? lastModified,
                        null,
                        null
                    );
                if (status != 200)
                    return new FeedResponse(status, current, null, null, null, $"HTTP {status}");
                var body = await ReadBodyAsync(response, cancellationToken).ConfigureAwait(false);
                if (body.Error is not null)
                    return FeedResponse.Fail(body.Error);
                return new FeedResponse(
                    200,
                    current,
                    responseEtag,
                    responseModified,
                    body.Bytes,
                    null
                );
            }
        }
        return FeedResponse.Fail("too many redirects");
    }

    public void Dispose() => _client.Dispose();

    private async Task<string?> GuardAddressAsync(Uri url, CancellationToken cancellationToken)
    {
        var (addresses, error) = await _addresses
            .ResolveAsync(url.IdnHost, cancellationToken)
            .ConfigureAwait(false);
        if (error is not null)
            return error;
        foreach (var address in addresses)
        {
            if (FeedAddresses.IsPrivate(address))
                return "the feed host resolves to a private, loopback or link-local address";
        }
        return addresses.Length == 0 ? "does not resolve" : null;
    }

    private static async Task<(byte[]? Bytes, string? Error)> ReadBodyAsync(
        HttpResponseMessage response,
        CancellationToken cancellationToken
    )
    {
        await using var stream = await response
            .Content.ReadAsStreamAsync(cancellationToken)
            .ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var chunk = new byte[8192];
        while (true)
        {
            int read;
            try
            {
                read = await stream.ReadAsync(chunk, cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                return (null, "timed out");
            }
            if (read == 0)
                break;
            if (buffer.Length + read > TrackLimits.MaxBodyBytes)
                return (null, "response exceeded 2 MiB");
            buffer.Write(chunk, 0, read);
        }
        return (buffer.ToArray(), null);
    }

    private static bool IsRedirect(HttpStatusCode status) =>
        status
            is HttpStatusCode.MovedPermanently
                or HttpStatusCode.Redirect
                or HttpStatusCode.RedirectMethod
                or HttpStatusCode.PermanentRedirect
                or HttpStatusCode.TemporaryRedirect;

    private static string? Header(HttpResponseMessage response, string name)
    {
        if (response.Headers.TryGetValues(name, out var values))
            return First(values);
        return
            response.Content is not null
            && response.Content.Headers.TryGetValues(name, out var content)
            ? First(content)
            : null;
    }

    private static string? First(IEnumerable<string> values)
    {
        foreach (var value in values)
        {
            if (value.Length > 0)
                return value;
        }
        return null;
    }

    private static SocketsHttpHandler DefaultHandler() =>
        new()
        {
            AllowAutoRedirect = false,
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TrackLimits.ConnectTimeout,
            UseCookies = false,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
        };
}
