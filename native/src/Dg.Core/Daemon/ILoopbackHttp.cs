namespace Dg.Core.Daemon;

public sealed record LoopbackResponse(int Status, ReadOnlyMemory<byte> Body);

public interface ILoopbackHttp
{
    Task<LoopbackResponse> GetAsync(
        int port,
        string path,
        string hostHeader,
        TimeSpan timeout,
        CancellationToken cancellationToken
    );

    /// <summary>A request with a method and extra headers.</summary>
    Task<LoopbackResponse> SendAsync(
        int port,
        string method,
        string path,
        string hostHeader,
        IReadOnlyList<KeyValuePair<string, string>> headers,
        TimeSpan timeout,
        CancellationToken cancellationToken
    ) =>
        method == "GET" && headers.Count == 0
            ? GetAsync(port, path, hostHeader, timeout, cancellationToken)
            : throw new NotSupportedException("this loopback client sends GET without extra headers only");

    /// <summary>A request with a body; the caller owns the body bytes and may clear them after the call.</summary>
    Task<LoopbackResponse> SendAsync(
        int port,
        string method,
        string path,
        string hostHeader,
        IReadOnlyList<KeyValuePair<string, string>> headers,
        ReadOnlyMemory<byte> body,
        TimeSpan timeout,
        CancellationToken cancellationToken
    ) => throw new NotSupportedException("this loopback client sends no body");
}
