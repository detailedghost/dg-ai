using System.IO.Pipelines;
using System.Net.WebSockets;
using System.Text;
using Dg.Core.Transport.WebSockets;

namespace Dg.Core.Tests.Transport.WebSockets;

public sealed class WebSocketHandshakeTests
{
    private sealed class DuplexStream(PipeReader reader, PipeWriter writer) : Stream
    {
        private readonly Stream _in = reader.AsStream();
        private readonly Stream _out = writer.AsStream();

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => throw new NotSupportedException();
        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override void Flush() => _out.Flush();

        public override Task FlushAsync(CancellationToken cancellationToken) => _out.FlushAsync(cancellationToken);

        public override int Read(byte[] buffer, int offset, int count) => _in.Read(buffer, offset, count);

        public override ValueTask<int> ReadAsync(Memory<byte> buffer, CancellationToken cancellationToken = default) =>
            _in.ReadAsync(buffer, cancellationToken);

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => _out.Write(buffer, offset, count);

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default) =>
            _out.WriteAsync(buffer, cancellationToken);
    }

    private static (Stream Client, Stream Server) Pair()
    {
        var up = new Pipe();
        var down = new Pipe();
        return (new DuplexStream(down.Reader, up.Writer), new DuplexStream(up.Reader, down.Writer));
    }

    private static async Task<string> ReadHeadAsync(Stream stream)
    {
        var sb = new StringBuilder();
        var one = new byte[1];
        while (!sb.ToString().EndsWith("\r\n\r\n", StringComparison.Ordinal))
        {
            await stream.ReadExactlyAsync(one);
            sb.Append((char)one[0]);
        }
        return sb.ToString();
    }

    private static async Task SendTextAsync(WebSocket socket, string text) =>
        await socket.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, CancellationToken.None);

    private static async Task<string> ReceiveTextAsync(WebSocket socket)
    {
        var buffer = new byte[256];
        var result = await socket.ReceiveAsync(buffer, CancellationToken.None);
        return Encoding.UTF8.GetString(buffer, 0, result.Count);
    }

    [Fact]
    public async Task ConnectAsync_KeepAliveWithASilentPeer_AbortsTheSocket()
    {
        var (clientStream, serverStream) = Pair();
        var connect = WebSocketHandshake.ConnectAsync(
            clientStream,
            "peer.test",
            "/link",
            TimeSpan.FromMilliseconds(50),
            TimeSpan.FromMilliseconds(200),
            TestContext.Current.CancellationToken
        );
        var head = await ReadHeadAsync(serverStream);
        var key = head.Split("Sec-WebSocket-Key: ")[1].Split("\r\n")[0];
        await serverStream.WriteAsync(
            Encoding.ASCII.GetBytes(
                $"HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {WebSocketHandshake.ComputeAccept(key)}\r\n\r\n"
            ),
            TestContext.Current.CancellationToken
        );
        using var client = await connect;

        _ = client.ReceiveAsync(new byte[16], CancellationToken.None);

        for (var attempt = 0; attempt < 1000 && client.State == WebSocketState.Open; attempt++)
            await Task.Delay(10, TestContext.Current.CancellationToken);
        Assert.NotEqual(WebSocketState.Open, client.State);
    }

    [Fact]
    public async Task ConnectAsync_AcceptAsync_PassTextFrameBothWays()
    {
        var (clientStream, serverStream) = Pair();
        var serverTask = Task.Run(async () =>
        {
            var head = await ReadHeadAsync(serverStream);
            var key = head.Split("\r\n").Single(l => l.StartsWith("Sec-WebSocket-Key:", StringComparison.Ordinal))["Sec-WebSocket-Key:".Length..].Trim();
            return await WebSocketHandshake.AcceptAsync(serverStream, key, TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(30), CancellationToken.None);
        });

        using var client = await WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", CancellationToken.None);
        using var server = await serverTask;

        await SendTextAsync(client, "ping");
        Assert.Equal("ping", await ReceiveTextAsync(server));
        await SendTextAsync(server, "pong");
        Assert.Equal("pong", await ReceiveTextAsync(client));
    }

    [Fact]
    public async Task ConnectAsync_WrongAcceptHash_Throws()
    {
        var (clientStream, serverStream) = Pair();
        var serverTask = Task.Run(async () =>
        {
            await ReadHeadAsync(serverStream);
            var bad = "HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA=\r\n\r\n";
            await serverStream.WriteAsync(Encoding.ASCII.GetBytes(bad), TestContext.Current.CancellationToken);
        }, TestContext.Current.CancellationToken);

        await Assert.ThrowsAsync<WebSocketException>(() => WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", TestContext.Current.CancellationToken));
        await serverTask;
    }

    [Fact]
    public async Task ConnectAsync_NonUpgradeStatus_Throws()
    {
        var (clientStream, serverStream) = Pair();
        var serverTask = Task.Run(async () =>
        {
            await ReadHeadAsync(serverStream);
            await serverStream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 400 Bad Request\r\n\r\n"), TestContext.Current.CancellationToken);
        }, TestContext.Current.CancellationToken);

        await Assert.ThrowsAsync<WebSocketException>(() => WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", TestContext.Current.CancellationToken));
        await serverTask;
    }

    private static async Task<WebSocket> ConnectAgainstAsync(string extraHeaders)
    {
        var (clientStream, serverStream) = Pair();
        var serverTask = Task.Run(
            async () =>
            {
                var head = await ReadHeadAsync(serverStream);
                var key = head.Split("\r\n").Single(l => l.StartsWith("Sec-WebSocket-Key:", StringComparison.Ordinal))["Sec-WebSocket-Key:".Length..].Trim();
                var response = $"HTTP/1.1 101 Switching Protocols\r\n{extraHeaders}Sec-WebSocket-Accept: {WebSocketHandshake.ComputeAccept(key)}\r\n\r\n";
                await serverStream.WriteAsync(Encoding.ASCII.GetBytes(response), TestContext.Current.CancellationToken);
            },
            TestContext.Current.CancellationToken
        );
        try
        {
            return await WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", TestContext.Current.CancellationToken);
        }
        finally
        {
            await serverTask;
        }
    }

    [Theory]
    [InlineData("Upgrade: websocket\r\nConnection: Upgrade\r\n")]
    [InlineData("upgrade: WebSocket\r\nconnection: keep-alive, upgrade\r\n")]
    public async Task ConnectAsync_UpgradeAndConnectionHeaders_Accepts(string headers)
    {
        using var socket = await ConnectAgainstAsync(headers);
        Assert.Equal(WebSocketState.Open, socket.State);
    }

    [Theory]
    [InlineData("Connection: Upgrade\r\n")]
    [InlineData("Upgrade: h2c\r\nConnection: Upgrade\r\n")]
    [InlineData("Upgrade: websocket\r\n")]
    [InlineData("Upgrade: websocket\r\nConnection: keep-alive\r\n")]
    public async Task ConnectAsync_MissingOrWrongUpgradeHeaders_Throws(string headers) =>
        await Assert.ThrowsAsync<WebSocketException>(() => ConnectAgainstAsync(headers));

    [Theory]
    [InlineData("Sec-WebSocket-Extensions: permessage-deflate\r\n")]
    [InlineData("Sec-WebSocket-Protocol: chat\r\n")]
    public async Task ConnectAsync_UnsolicitedNegotiation_Throws(string extra) =>
        await Assert.ThrowsAsync<WebSocketException>(() => ConnectAgainstAsync("Upgrade: websocket\r\nConnection: Upgrade\r\n" + extra));

    [Theory]
    [InlineData("peer.test\r\nX: y", "/link")]
    [InlineData("peer test", "/link")]
    [InlineData("peer.test", "/li nk")]
    [InlineData("peer.test", "/link\r\nX: y")]
    [InlineData("peer.test", "link")]
    public async Task ConnectAsync_InvalidHostOrPath_Throws(string host, string path)
    {
        var (clientStream, _) = Pair();
        await Assert.ThrowsAsync<ArgumentException>(() => WebSocketHandshake.ConnectAsync(clientStream, host, path, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ConnectAsync_DuplicateAccept_Throws() =>
        await Assert.ThrowsAsync<WebSocketException>(() => ConnectAgainstAsync("Upgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: AAAAAAAAAAAAAAAAAAAAAAAAAAA=\r\n"));

    [Theory]
    [InlineData("HTTP/1.0 101 Switching Protocols")]
    [InlineData("INVALID 101 Switching Protocols")]
    public async Task ConnectAsync_WrongHttpVersion_Throws(string statusLine)
    {
        var (clientStream, serverStream) = Pair();
        var serverTask = Task.Run(
            async () =>
            {
                var head = await ReadHeadAsync(serverStream);
                var key = head.Split("\r\n").Single(l => l.StartsWith("Sec-WebSocket-Key:", StringComparison.Ordinal))["Sec-WebSocket-Key:".Length..].Trim();
                var response = $"{statusLine}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: {WebSocketHandshake.ComputeAccept(key)}\r\n\r\n";
                await serverStream.WriteAsync(Encoding.ASCII.GetBytes(response), TestContext.Current.CancellationToken);
            },
            TestContext.Current.CancellationToken
        );
        await Assert.ThrowsAsync<WebSocketException>(() => WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", TestContext.Current.CancellationToken));
        await serverTask;
    }

    [Fact]
    public async Task ConnectAsync_OversizedHead_Throws()
    {
        var (clientStream, serverStream) = Pair();
        var serverTask = Task.Run(
            async () =>
            {
                await ReadHeadAsync(serverStream);
                await serverStream.WriteAsync(Encoding.ASCII.GetBytes("HTTP/1.1 101 X\r\n" + new string('a', 20000)), TestContext.Current.CancellationToken);
            },
            TestContext.Current.CancellationToken
        );
        await Assert.ThrowsAsync<WebSocketException>(() => WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", TestContext.Current.CancellationToken));
        await serverTask;
    }

    [Fact]
    public async Task ConnectAsync_Canceled_Throws()
    {
        var (clientStream, _) = Pair();
        using var cts = new CancellationTokenSource(TimeSpan.FromMilliseconds(100));
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => WebSocketHandshake.ConnectAsync(clientStream, "peer.test", "/link", cts.Token));
    }

    private sealed class BufferedStream(Stream inner) : Stream
    {
        private readonly MemoryStream _pending = new();

        public override bool CanRead => true;
        public override bool CanSeek => false;
        public override bool CanWrite => true;
        public override long Length => throw new NotSupportedException();
        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override void Flush() => FlushAsync(CancellationToken.None).GetAwaiter().GetResult();

        public override async Task FlushAsync(CancellationToken cancellationToken)
        {
            await inner.WriteAsync(_pending.ToArray(), cancellationToken);
            _pending.SetLength(0);
        }

        public override int Read(byte[] buffer, int offset, int count) => 0;

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => _pending.Write(buffer, offset, count);

        public override ValueTask WriteAsync(ReadOnlyMemory<byte> buffer, CancellationToken cancellationToken = default)
        {
            _pending.Write(buffer.Span);
            return ValueTask.CompletedTask;
        }
    }

    [Fact]
    public async Task AcceptAsync_BufferedStream_FlushesResponse()
    {
        var sink = new MemoryStream();
        using var socket = await WebSocketHandshake.AcceptAsync(new BufferedStream(sink), "dGhlIHNhbXBsZSBub25jZQ==", TimeSpan.FromSeconds(30), TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        Assert.Contains("101 Switching Protocols", Encoding.ASCII.GetString(sink.ToArray()));
    }

    [Theory]
    [InlineData("k", "websocket", "13", true)]
    [InlineData("k", "WebSocket", "13", true)]
    [InlineData("", "websocket", "13", false)]
    [InlineData(null, "websocket", "13", false)]
    [InlineData("k", "h2c", "13", false)]
    [InlineData("k", "websocket", "8", false)]
    public void IsValidRequest_ChecksKeyUpgradeAndVersion(string? key, string? upgrade, string? version, bool expected) =>
        Assert.Equal(expected, WebSocketHandshake.IsValidRequest(key, upgrade, version));

    [Fact]
    public void ComputeAccept_RfcSampleKey_MatchesRfcValue() =>
        Assert.Equal("s3pPLMBiTxaQ9kYGzzhZRbK+xOo=", WebSocketHandshake.ComputeAccept("dGhlIHNhbXBsZSBub25jZQ=="));
}
