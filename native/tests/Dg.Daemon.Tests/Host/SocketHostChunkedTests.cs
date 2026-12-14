using System.Net;
using System.Net.Sockets;
using System.Security.Cryptography;
using System.Text;
using Dg.Daemon.Log;

namespace Dg.Daemon.Tests.Host;

public sealed class SocketHostChunkedTests : IDisposable
{
    private const string OverText = "refused: body over the route cap";
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);
    private readonly string _root = Directory.CreateTempSubdirectory("dg-daemon-host-chunked-").FullName;
    private readonly List<DaemonLogger> _loggers = [];

    public void Dispose()
    {
        foreach (var logger in _loggers)
            logger.FlushAsync().GetAwaiter().GetResult();
        Directory.Delete(_root, recursive: true);
    }

    private sealed class DigestHandler(long cap, int headroom) : IDaemonHandler
    {
        public async ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct)
        {
            var read = await request.BodySource!.ReadAsync(cap, headroom, ct);
            if (read.TooLarge)
                return DaemonResponse.Text(413, OverText);
            var span = read.Bytes.Span;
            var zeroed = !span[..headroom].ContainsAnyExcept((byte)0);
            return DaemonResponse.Text(200, $"{read.Bytes.Length - headroom} {zeroed} {Convert.ToHexString(SHA256.HashData(span[headroom..]))}");
        }

        public ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct) => ValueTask.CompletedTask;
    }

    private static byte[] Patterned(int size)
    {
        var bytes = new byte[size];
        for (var i = 0; i < size; i++)
            bytes[i] = (byte)((i * 31) + 7);
        return bytes;
    }

    private static byte[] Chunked(ReadOnlySpan<byte> body, int chunkBytes, string trailer = "")
    {
        using var wire = new MemoryStream();
        for (var at = 0; at < body.Length; at += chunkBytes)
        {
            var size = Math.Min(chunkBytes, body.Length - at);
            wire.Write(Encoding.ASCII.GetBytes($"{size:x}\r\n"));
            wire.Write(body.Slice(at, size));
            wire.Write("\r\n"u8);
        }
        wire.Write(Encoding.ASCII.GetBytes($"0\r\n{trailer}\r\n"));
        return wire.ToArray();
    }

    private async Task<string> ExchangeAsync(IDaemonHandler handler, byte[] wireBody, bool halfClose = false)
    {
        var port = ServeHarness.FreePort();
        var logger = new DaemonLogger(Path.Combine(_root, "log"), TimeProvider.System);
        _loggers.Add(logger);
        await using var host = new SocketHost(logger);
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(handler, stop.Token);
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port, TestContext.Current.CancellationToken);
        var stream = client.GetStream();
        var head = Encoding.Latin1.GetBytes($"POST /x HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nTransfer-Encoding: chunked\r\n\r\n");
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        deadline.CancelAfter(Limit);
        var writing = WriteAllAsync(stream, head, wireBody, deadline.Token)
            .ContinueWith(_ => { if (halfClose) client.Client.Shutdown(SocketShutdown.Send); }, TaskScheduler.Default);
        var reply = new StringBuilder();
        var buffer = new byte[4096];
        try
        {
            int read;
            while ((read = await stream.ReadAsync(buffer, deadline.Token)) > 0)
                reply.Append(Encoding.Latin1.GetString(buffer, 0, read));
        }
        catch (IOException) { }
        await writing;
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);
        return reply.ToString();
    }

    private static async Task WriteAllAsync(Stream stream, byte[] head, byte[] body, CancellationToken ct)
    {
        try
        {
            await stream.WriteAsync(head, ct);
            await stream.WriteAsync(body, ct);
        }
        catch (IOException) { }
    }

    [Fact]
    public async Task Chunked_ManyChunksOfALargeBody_AreDecodedByteForByteAfterTheHeadroom()
    {
        var body = Patterned((8 * 1024 * 1024) + 5);

        var reply = await ExchangeAsync(new DigestHandler(body.Length, 28), Chunked(body, 61 * 1024));

        Assert.StartsWith("HTTP/1.1 200", reply, StringComparison.Ordinal);
        Assert.EndsWith($"{body.Length} True {Convert.ToHexString(SHA256.HashData(body))}", reply, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Chunked_ChunkExtensionsAndASmallTrailer_AreAccepted()
    {
        var wire = "3;name=value\r\nabc\r\n2\r\nde\r\n0\r\nX-Trailer: yes\r\n\r\n"u8.ToArray();

        var reply = await ExchangeAsync(new DigestHandler(64, 0), wire);

        Assert.EndsWith($"5 True {Convert.ToHexString(SHA256.HashData("abcde"u8))}", reply, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData(0, "HTTP/1.1 200")]
    [InlineData(1, "HTTP/1.1 413")]
    public async Task Chunked_BodyAtTheCapAndOneByteOver_IsReadOrRefusedWithTheRouteText(int extra, string status)
    {
        const int cap = 1024 * 1024;
        var body = Patterned(cap + extra);

        var reply = await ExchangeAsync(new DigestHandler(cap, 28), Chunked(body, 64 * 1024));

        Assert.StartsWith(status, reply, StringComparison.Ordinal);
        Assert.EndsWith(extra == 0 ? $"{cap} True {Convert.ToHexString(SHA256.HashData(body))}" : OverText, reply, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Chunked_AChunkThatDeclaresFarMoreThanTheCap_IsRefusedWithoutWaitingForItsBytes()
    {
        const long cap = 64 * 1024;
        var wire = Encoding.ASCII.GetBytes($"{512L * 1024 * 1024:x}\r\n0123456789");

        var clock = System.Diagnostics.Stopwatch.StartNew();
        var reply = await ExchangeAsync(new DigestHandler(cap, 28), wire);

        Assert.StartsWith("HTTP/1.1 413", reply, StringComparison.Ordinal);
        Assert.EndsWith(OverText, reply, StringComparison.Ordinal);
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(5), $"answered after {clock.Elapsed}");
    }

    [Fact]
    public async Task Chunked_WhitespaceBeforeAChunkExtension_IsAccepted()
    {
        var wire = "3 \t;name=value\r\nabc\r\n0\r\n\r\n"u8.ToArray();

        var reply = await ExchangeAsync(new DigestHandler(64, 0), wire);

        Assert.EndsWith($"3 True {Convert.ToHexString(SHA256.HashData("abc"u8))}", reply, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("in the chunk data", "3\r\nab")]
    [InlineData("in the size line", "3")]
    [InlineData("after the data", "3\r\nabc")]
    [InlineData("in the trailers", "3\r\nabc\r\n0\r\nX-T: 1")]
    public async Task Chunked_ClientHalfClosesMidBody_Answers400(string where, string wire)
    {
        var reply = await ExchangeAsync(new DigestHandler(1024 * 1024, 0), Encoding.Latin1.GetBytes(wire), halfClose: true);

        Assert.True(reply.StartsWith("HTTP/1.1 400", StringComparison.Ordinal), $"{where}: {reply}");
        Assert.EndsWith("malformed chunked body", reply, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Chunked_WhitespaceWithoutAnExtension_IsMalformed()
    {
        var reply = await ExchangeAsync(new DigestHandler(64, 0), "3 \r\nabc\r\n0\r\n\r\n"u8.ToArray());

        Assert.StartsWith("HTTP/1.1 400", reply, StringComparison.Ordinal);
    }

    public static TheoryData<string, string> Framing() =>
        new()
        {
            { "bad hex size", "zz\r\nabc\r\n0\r\n\r\n" },
            { "empty size", "\r\nabc\r\n0\r\n\r\n" },
            { "missing CRLF after the data", "3\r\nabcX\r\n0\r\n\r\n" },
            { "bare LF after the size", "3\nabc\r\n0\r\n\r\n" },
            { "size overflow", "10000000000000000\r\nabc\r\n0\r\n\r\n" },
            { "size line too long", $"3;{new string('e', 5 * 1024)}\r\nabc\r\n0\r\n\r\n" },
            { "trailers too large", $"3\r\nabc\r\n0\r\n{string.Concat(Enumerable.Repeat($"X-Pad: {new string('t', 1000)}\r\n", 20))}\r\n" },
        };

    [Theory]
    [MemberData(nameof(Framing))]
    public async Task Chunked_MalformedFraming_Answers400AndCloses(string why, string wire)
    {
        var reply = await ExchangeAsync(new DigestHandler(1024 * 1024, 0), Encoding.Latin1.GetBytes(wire));

        Assert.True(reply.StartsWith("HTTP/1.1 400", StringComparison.Ordinal), $"{why}: {reply}");
        Assert.EndsWith("malformed chunked body", reply, StringComparison.Ordinal);
        Assert.Contains("Connection: close\r\n", reply, StringComparison.Ordinal);
    }
}
