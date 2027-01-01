using System.Net;
using System.Net.Sockets;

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

    public bool IsOk =>
        Error is null && Status is >= 200 and <= 299 && Status != 204 && Body is not null;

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
    private readonly TimeSpan _timeout;

    public FeedHttpClient()
        : this(new DnsFeedAddresses()) { }

    internal FeedHttpClient(IFeedAddresses addresses)
        : this(DefaultHandler(addresses), addresses, TrackLimits.TotalTimeout) { }

    public FeedHttpClient(HttpMessageHandler handler, IFeedAddresses addresses, TimeSpan timeout)
    {
        ArgumentNullException.ThrowIfNull(handler);
        ArgumentNullException.ThrowIfNull(addresses);
        _addresses = addresses;
        _timeout = timeout;
        _client = new HttpClient(handler, disposeHandler: true)
        {
            Timeout = Timeout.InfiniteTimeSpan,
        };
    }

    public async Task<FeedResponse> GetAsync(
        Uri url,
        string? etag,
        string? lastModified,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(url);
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        deadline.CancelAfter(_timeout);
        var token = deadline.Token;
        var current = url;
        for (var hop = 0; hop <= TrackLimits.MaxRedirects; hop++)
        {
            if (FeedUrls.Guard(current, redirect: hop > 0) is { } blocked)
                return FeedResponse.Fail(blocked);
            try
            {
                if (await GuardAddressAsync(current, token).ConfigureAwait(false) is { } address)
                    return FeedResponse.Fail(address);
            }
            catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
            {
                return FeedResponse.Fail("timed out");
            }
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
                    .SendAsync(request, HttpCompletionOption.ResponseHeadersRead, token)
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
                if (status is < 200 or > 299 || status == 204)
                    return new FeedResponse(status, current, null, null, null, $"HTTP {status}");
                (byte[]? Bytes, string? Error) body;
                try
                {
                    body = await ReadBodyAsync(response, token, cancellationToken)
                        .ConfigureAwait(false);
                }
                catch (OperationCanceledException) when (!cancellationToken.IsCancellationRequested)
                {
                    return FeedResponse.Fail("timed out");
                }
                if (body.Error is not null)
                    return FeedResponse.Fail(body.Error);
                return new FeedResponse(
                    status,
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
        CancellationToken cancellationToken,
        CancellationToken caller
    )
    {
        await using var stream = await response
            .Content.ReadAsStreamAsync(cancellationToken)
            .ConfigureAwait(false);
        using var buffer = new MemoryStream();
        var chunk = new byte[TrackLimits.ReadBufferBytes];
        while (true)
        {
            int read;
            try
            {
                read = await stream.ReadAsync(chunk, cancellationToken).ConfigureAwait(false);
            }
            catch (OperationCanceledException) when (!caller.IsCancellationRequested)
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

    internal static SocketsHttpHandler DefaultHandler(IFeedAddresses addresses) =>
        new()
        {
            AllowAutoRedirect = false,
            AutomaticDecompression = DecompressionMethods.All,
            ConnectTimeout = TrackLimits.ConnectTimeout,
            UseCookies = false,
            UseProxy = false,
            PooledConnectionLifetime = TimeSpan.FromMinutes(5),
            ConnectCallback = (context, cancellationToken) =>
                ConnectAsync(addresses, context, cancellationToken),
        };

    private static async ValueTask<Stream> ConnectAsync(
        IFeedAddresses addresses,
        SocketsHttpConnectionContext context,
        CancellationToken cancellationToken
    )
    {
        var (resolved, error) = await addresses
            .ResolveAsync(context.DnsEndPoint.Host, cancellationToken)
            .ConfigureAwait(false);
        if (error is not null)
            throw new HttpRequestException(error);
        if (resolved.Length == 0)
            throw new HttpRequestException("does not resolve");
        foreach (var address in resolved)
        {
            if (FeedAddresses.IsPrivate(address))
                throw new HttpRequestException(
                    "the feed host resolves to a private, loopback or link-local address"
                );
        }
        Exception? last = null;
        foreach (var address in resolved)
        {
            var socket = new Socket(address.AddressFamily, SocketType.Stream, ProtocolType.Tcp)
            {
                NoDelay = true,
            };
            try
            {
                await socket
                    .ConnectAsync(
                        new IPEndPoint(address, context.DnsEndPoint.Port),
                        cancellationToken
                    )
                    .ConfigureAwait(false);
                return new NetworkStream(socket, ownsSocket: true);
            }
            catch (Exception ex) when (ex is SocketException or OperationCanceledException)
            {
                socket.Dispose();
                last = ex;
                if (ex is OperationCanceledException)
                    throw;
            }
        }
        throw new HttpRequestException("connect failed", last);
    }
}
