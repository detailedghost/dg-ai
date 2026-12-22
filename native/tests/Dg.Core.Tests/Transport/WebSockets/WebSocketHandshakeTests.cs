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
