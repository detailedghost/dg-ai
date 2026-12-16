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

    private sealed record Received(long ContentLength, long BodyBytes, int HeadBytes);

    [Fact]
    public async Task SendAsync_BodyOf8MiBAndHeadersOf64KiBToASlowReader_DeliversExactlyContentLengthBytesAndGetsTheAnswer()
    {
        var ct = TestContext.Current.CancellationToken;
        const int bodyLength = 8 << 20;
        var body = new byte[bodyLength];
        Random.Shared.NextBytes(body);
        List<KeyValuePair<string, string>> headers = [.. Enumerable.Range(0, 16).Select(index => new KeyValuePair<string, string>($"X-Pad-{index}", new string('p', 4096)))];
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var server = Task.Run(
            async () =>
            {
                using var client = await listener.AcceptTcpClientAsync(ct);
                var stream = client.GetStream();
                var head = new List<byte>();
                var chunk = new byte[16 * 1024];
                var bodySeen = 0L;
                var headEnd = -1;
                var contentLength = -1L;
                while (headEnd < 0 || bodySeen < contentLength)
                {
                    var read = await stream.ReadAsync(chunk, ct);
                    Assert.NotEqual(0, read);
                    if (headEnd < 0)
                    {
                        head.AddRange(chunk.AsSpan(0, read));
                        headEnd = IndexOfHeadEnd(head);
                        if (headEnd >= 0)
                        {
                            var text = Encoding.ASCII.GetString([.. head.Take(headEnd)]);
                            contentLength = long.Parse(text.Split("\r\n").Single(line => line.StartsWith("Content-Length: ", StringComparison.Ordinal))["Content-Length: ".Length..], System.Globalization.CultureInfo.InvariantCulture);
                            bodySeen = head.Count - (headEnd + 4);
                        }
                    }
                    else
                    {
                        bodySeen += read;
                    }
                    await Task.Delay(1, ct);
                }
                await stream.WriteAsync("HTTP/1.1 200 OK\r\nContent-Length: 2\r\n\r\nok"u8.ToArray(), ct);
                return new Received(contentLength, bodySeen, headEnd + 4);
            },
            ct
        );

        var response = await LoopbackHttp.Shared.SendAsync(port, "POST", "/upload", $"127.0.0.1:{port}", headers, body, TimeSpan.FromSeconds(60), ct);
        var received = await server;

        Assert.Equal(200, response.Status);
        Assert.Equal(bodyLength, received.ContentLength);
        Assert.Equal(bodyLength, received.BodyBytes);
        Assert.True(received.HeadBytes > 64 * 1024);
    }

    private static int IndexOfHeadEnd(List<byte> bytes)
    {
        var span = System.Runtime.InteropServices.CollectionsMarshal.AsSpan(bytes);
        return span.IndexOf("\r\n\r\n"u8);
    }

    [Fact]
    public async Task SendAllAsync_ShortWrites_SendsEveryByteInOrder()
    {
        var sent = new List<byte>();
        ValueTask<int> Send(ReadOnlyMemory<byte> buffer, CancellationToken ct)
        {
            var take = Math.Min(3, buffer.Length);
            sent.AddRange(buffer[..take].ToArray());
            return ValueTask.FromResult(take);
        }

        await LoopbackHttp.SendAllAsync(Send, "0123456789"u8.ToArray(), TestContext.Current.CancellationToken);

        Assert.Equal("0123456789"u8.ToArray(), sent.ToArray());
    }

    [Fact]
    public async Task SendAllAsync_ZeroByteWrite_ThrowsIOException() =>
        await Assert.ThrowsAsync<IOException>(async () =>
            await LoopbackHttp.SendAllAsync((_, _) => ValueTask.FromResult(0), "x"u8.ToArray(), TestContext.Current.CancellationToken)
        );
}
