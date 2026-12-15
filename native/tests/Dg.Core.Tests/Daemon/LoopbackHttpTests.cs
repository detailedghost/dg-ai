using System.Net;
using System.Net.Sockets;
using System.Text;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class LoopbackHttpTests
{
    private static async Task<LoopbackResponse> AnswerAsync(byte[] answer, bool viaSend = false)
    {
        var ct = TestContext.Current.CancellationToken;
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var server = Task.Run(
            async () =>
            {
                using var client = await listener.AcceptTcpClientAsync(ct);
                var stream = client.GetStream();
                var request = new List<byte>();
                var chunk = new byte[256];
                while (!request.ToArray().AsSpan().EndsWith("\r\n\r\n"u8))
                    request.AddRange(chunk.AsSpan(0, await stream.ReadAsync(chunk, ct)));
                try
                {
                    await stream.WriteAsync(answer, ct);
                }
                catch (IOException) { }
            },
            ct
        );
        try
        {
            var host = $"127.0.0.1:{port}";
            var timeout = TimeSpan.FromSeconds(30);
            return viaSend
                ? await LoopbackHttp.Shared.SendAsync(port, "GET", "/jobs", host, [], timeout, ct)
                : await LoopbackHttp.Shared.GetAsync(port, "/jobs", host, timeout, ct);
        }
        finally
        {
            await server;
        }
    }

    private static byte[] Sized(string contentLength, int bodyBytes) =>
        [.. Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Length: {contentLength}\r\n\r\n"), .. new byte[bodyBytes]];

    [Fact]
    public async Task GetAsync_ContentLengthAboveOneMebibyte_ReadsTheWholeBody()
    {
        const int length = (1 << 20) * 3;

        var response = await AnswerAsync(Sized($"{length}", length));

        Assert.Equal(200, response.Status);
        Assert.Equal(length, response.Body.Length);
    }

    [Fact]
    public async Task GetAsync_ContentLengthAboveTheCeiling_ThrowsIOException()
    {
        var failure = await Assert.ThrowsAsync<IOException>(() => AnswerAsync(Sized($"{(64 << 20) + 1}", 1024)));

        Assert.Equal("the loopback answer is larger than the limit", failure.Message);
    }

    [Fact]
    public async Task GetAsync_NoContentLengthAboveOneMebibyte_StopsAtOneMebibyte()
    {
        byte[] answer = [.. "HTTP/1.1 200 OK\r\n\r\n"u8, .. new byte[(1 << 20) * 2]];

        var response = await AnswerAsync(answer);

        Assert.Equal(200, response.Status);
        Assert.Equal((1 << 20) - 19, response.Body.Length);
    }

    [Fact]
    public async Task SendAsync_BodyLargerThanOneMiB_ReturnsTheWholeBody()
    {
        const int length = (1 << 20) * 3 + 17;
        var body = Enumerable.Range(0, length).Select(i => (byte)(i % 251)).ToArray();
        byte[] answer = [.. Encoding.ASCII.GetBytes($"HTTP/1.1 200 OK\r\nContent-Length: {length}\r\n\r\n"), .. body];

        var response = await AnswerAsync(answer, viaSend: true);

        Assert.Equal(200, response.Status);
        Assert.Equal(length, response.Body.Length);
        Assert.True(response.Body.Span.SequenceEqual(body));
        Assert.Equal(body[^16..], response.Body.Span[^16..].ToArray());
    }

    [Fact]
    public async Task SendAsync_BodyAboveTheHardCeiling_ThrowsIOException()
    {
        var failure = await Assert.ThrowsAsync<IOException>(() => AnswerAsync(Sized($"{(64 << 20) + 1}", 1024), viaSend: true));

        Assert.Equal("the loopback answer is larger than the limit", failure.Message);
    }

    [Fact]
    public async Task SendAsync_NoContentLengthAboveOneMiB_StopsAtTheDefaultBound()
    {
        const int bodyBytes = (1 << 20) * 2;
        byte[] answer = [.. "HTTP/1.1 200 OK\r\n\r\n"u8, .. new byte[bodyBytes]];

        var response = await AnswerAsync(answer, viaSend: true);

        Assert.Equal(200, response.Status);
        Assert.Equal((1 << 20) - 19, response.Body.Length);
    }

    [Fact]
    public async Task SendAsync_ContentLengthOfExactlyTheCeiling_IsNotRefused()
    {
        var response = await AnswerAsync(Sized($"{64 << 20}", 1024), viaSend: true);

        Assert.Equal(200, response.Status);
        Assert.Equal(1024, response.Body.Length);
    }
}
