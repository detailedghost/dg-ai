using System.Text;

namespace Dg.Daemon.Tests.Host;

public sealed class SocketHostTests(ServeHarness serve) : IClassFixture<ServeHarness>
{
    [Theory]
    [InlineData("GARBAGE\r\n\r\n")]
    [InlineData("GET /healthz\r\n\r\n")]
    [InlineData("GET /healthz FTP/1.0\r\n\r\n")]
    [InlineData("GET /healthz HTTP/1.1\r\nno-colon-line\r\n\r\n")]
    public async Task Request_Malformed_Returns400(string request)
    {
        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 400", reply);
    }

    [Fact]
    public async Task Request_ChunkedBodyForARouteThatReadsNone_IsAnsweredByTheRoute()
    {
        var request = $"POST /x HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nTransfer-Encoding: chunked\r\n\r\n5\r\nhello\r\n0\r\n\r\n";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 404", reply);
    }

    [Fact]
    public async Task Request_ContentLengthWithChunked_Returns400()
    {
        var request = $"POST /x HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nContent-Length: 5\r\nTransfer-Encoding: chunked\r\n\r\n0\r\n\r\n";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 400", reply);
        Assert.EndsWith("content-length with transfer-encoding", reply);
    }

    [Theory]
    [InlineData("gzip")]
    [InlineData("gzip, chunked")]
    [InlineData("chunked, chunked")]
    public async Task Request_TransferEncodingOtherThanChunked_Returns400(string coding)
    {
        var request = $"POST /x HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nTransfer-Encoding: {coding}\r\n\r\n0\r\n\r\n";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 400", reply);
        Assert.EndsWith("unsupported transfer-encoding", reply);
    }

    [Fact]
    public async Task Request_OversizeHead_Returns431()
    {
        var request = $"GET /healthz HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nX-Pad: {new string('a', 20 * 1024)}\r\n\r\n";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 431", reply);
    }

    [Fact]
    public async Task Request_NonNumericContentLength_Returns400()
    {
        var request = $"POST /x HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nContent-Length: abc\r\n\r\n";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 400", reply);
    }

    [Fact]
    public async Task Request_ContentLengthAboveLimit_IsLeftToTheRoute()
    {
        var request = $"POST /x HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nContent-Length: {RepoPaths.ChatLimit("CHAT_MAX_ASSET_BYTES") + 1}\r\n\r\n";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 404", reply);
    }

    [Fact]
    public async Task Request_BodyForARouteThatReadsNone_IsAnswered()
    {
        var body = new string('b', 5000);
        var request = $"POST /nope HTTP/1.1\r\nHost: {serve.LoopbackAuthority}\r\nContent-Length: {Encoding.ASCII.GetByteCount(body)}\r\n\r\n{body}";

        var reply = await serve.RawExchangeAsync(request, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 404", reply);
    }
}
