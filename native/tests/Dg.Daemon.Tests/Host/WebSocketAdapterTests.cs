using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using Dg.Daemon.Host;

namespace Dg.Daemon.Tests.Host;

public sealed class WebSocketAdapterTests
{
    [Fact]
    public async Task SendTextAsync_ConcurrentSends_AllArrive()
    {
        const int sends = 64;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);

        var senders = Enumerable.Range(0, sends).Select(i => adapter.SendTextAsync($"frame-{i}", cts.Token).AsTask());
        await Task.WhenAll(senders);

        var buffer = new byte[64];
        var seen = new HashSet<string>();
        for (var i = 0; i < sends; i++)
        {
            var received = await client.ReceiveAsync(buffer, cts.Token);
            seen.Add(Encoding.UTF8.GetString(buffer, 0, received.Count));
        }
        Assert.Equal(sends, seen.Count);
    }

    [Fact]
    public async Task SendTextAsync_RacingClose_NeverThrowsInvalidOperation()
    {
        const int sends = 64;
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        var drain = Task.Run(async () =>
        {
            var buffer = new byte[16 * 1024];
            try
            {
                while ((await client.ReceiveAsync(buffer, cts.Token)).MessageType != WebSocketMessageType.Close) { }
            }
            catch (WebSocketException) { }
        }, cts.Token);
        var payload = new string('x', 256 * 1024);

        var senders = Enumerable.Range(0, sends).Select(_ => Task.Run(async () =>
        {
            try { await adapter.SendTextAsync(payload, cts.Token); }
            catch (WebSocketException) { }
        }, cts.Token)).ToList();
        var closing = Task.Run(async () => await adapter.CloseAsync(1000, "bye", cts.Token), cts.Token);

        await Task.WhenAll([.. senders, closing]);
        await drain;
    }

    [Fact]
    public async Task SendTextAsync_AfterTheSocketIsCloseSent_DoesNotThrow()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        await adapter.CloseAsync(1000, "bye", cts.Token);

        var failure = await Record.ExceptionAsync(async () => await adapter.SendTextAsync("late", cts.Token));

        Assert.Null(failure);
    }

    [Fact]
    public async Task ReceiveAsync_MessageAboveCap_AbortsTheConnectionWithNoCloseFrame()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);

        _ = client.SendAsync(new byte[2 * 1024 * 1024], WebSocketMessageType.Text, true, cts.Token);
        var frame = await adapter.ReceiveAsync(cts.Token);
        var closeBuffer = new byte[64];

        Assert.Null(frame);
        await Assert.ThrowsAsync<WebSocketException>(async () => await client.ReceiveAsync(closeBuffer, cts.Token));
    }

    [Fact]
    public async Task ReceiveAsync_MessageAbove64KiB_ReleasesTheOversizedBufferBackToTheInitialCapacity()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        var initial = adapter.ReceiveCapacity;
        var large = new string('x', 500 * 1024);

        var receiving = adapter.ReceiveAsync(cts.Token);
        await client.SendAsync(Encoding.UTF8.GetBytes(large), WebSocketMessageType.Text, true, cts.Token);
        var frame = await receiving;

        Assert.Equal(large, Encoding.UTF8.GetString(frame!));
        Assert.Equal(initial, adapter.ReceiveCapacity);
    }

    [Fact]
    public async Task ReceiveAsync_MessageUpTo64KiB_KeepsTheGrownBufferForTheNextMessage()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        var initial = adapter.ReceiveCapacity;

        await client.SendAsync(Encoding.UTF8.GetBytes(new string('x', 32 * 1024)), WebSocketMessageType.Text, true, cts.Token);
        await adapter.ReceiveAsync(cts.Token);

        Assert.True(adapter.ReceiveCapacity > initial);
        Assert.True(adapter.ReceiveCapacity <= 64 * 1024);
    }

    [Fact]
    public async Task ReceiveAsync_BinaryMessage_ReturnsItsUtf8TextLikeATextMessage()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        const string json = "{\"type\":\"keepalive\"}";

        await client.SendAsync(Encoding.UTF8.GetBytes(json), WebSocketMessageType.Binary, true, cts.Token);
        var binary = await adapter.ReceiveAsync(cts.Token);
        await client.SendAsync(Encoding.UTF8.GetBytes(json), WebSocketMessageType.Text, true, cts.Token);
        var text = await adapter.ReceiveAsync(cts.Token);

        Assert.Equal(json, Encoding.UTF8.GetString(binary!));
        Assert.Equal(text, binary);
    }

    [Fact]
    public async Task ReceiveAsync_MalformedBinaryMessage_ReachesTheSocketsReducerAsAnInvalidFrame()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        using var rig = new SocketRig();
        var id = rig.Open();

        await client.SendAsync(new byte[] { 0xFF, 0xFE, 0x00, 0x7B }, WebSocketMessageType.Binary, true, cts.Token);
        var text = await adapter.ReceiveAsync(cts.Token);
        rig.Raw(id, text!);

        Assert.NotNull(text);
        Assert.Equal(1, rig.State.Sockets.Get(id)!.InvalidFrames);
    }

    [Fact]
    public async Task LastMessageBytes_InvalidUtf8BinaryMessage_ReportsTheWireSizeNotTheDecodedSize()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        var invalid = new byte[100];
        Array.Fill(invalid, (byte)0xFF);

        await client.SendAsync(invalid, WebSocketMessageType.Binary, true, cts.Token);
        var text = await adapter.ReceiveAsync(cts.Token);

        Assert.Equal(100, adapter.LastMessageBytes);
        Assert.Equal(300, text!.Length);
    }

    private static async Task<(WebSocket Server, WebSocket Client)> PairAsync(CancellationToken ct)
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var accepting = listener.AcceptSocketAsync(ct).AsTask();
        var clientSocket = new Socket(SocketType.Stream, ProtocolType.Tcp);
        await clientSocket.ConnectAsync(listener.LocalEndpoint, ct);
        var serverSocket = await accepting;
        var server = WebSocket.CreateFromStream(new NetworkStream(serverSocket, true), new WebSocketCreationOptions { IsServer = true });
        var client = WebSocket.CreateFromStream(new NetworkStream(clientSocket, true), new WebSocketCreationOptions { IsServer = false });
        return (server, client);
    }
}
