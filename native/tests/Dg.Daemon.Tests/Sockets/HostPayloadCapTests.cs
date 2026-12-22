using Dg.Daemon.Wire;
using System.Net;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;

namespace Dg.Daemon.Tests.Sockets;

public sealed class HostPayloadCapTests
{
    private static int RecordedCloseCode()
    {
        var steps = WsTranscripts.Find("limits", WsReplay.HostCapScenario).GetProperty("steps").EnumerateArray();
        return steps.Single(step => step.GetProperty("op").GetString() == "expectClose").GetProperty("code").GetInt32();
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

    [Fact]
    public async Task ReceiveTextAsync_FrameOfTheChatLimitPlusTheHeadroom_IsDelivered()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        var text = new string('x', ChatFormat.MaxPayloadBytes + SocketLimits.PayloadHeadroomBytes);

        var send = client.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, cts.Token);

        Assert.Equal(text.Length, (await adapter.ReceiveTextAsync(cts.Token))?.Length);
        await send;
    }

    [Fact]
    public async Task ReceiveTextAsync_FrameOneByteAboveTheCap_AbortsWithNoCloseFrameAsTheBunDaemonRecorded()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var (server, client) = await PairAsync(cts.Token);
        using var serverSocket = server;
        using var clientSocket = client;
        var adapter = new WebSocketAdapter(server);
        var text = new string('x', ChatFormat.MaxPayloadBytes + SocketLimits.PayloadHeadroomBytes + 1);
        var send = client.SendAsync(Encoding.UTF8.GetBytes(text), WebSocketMessageType.Text, true, cts.Token);

        var frame = await adapter.ReceiveTextAsync(cts.Token);

        Assert.Null(frame);
        Assert.Equal(1006, RecordedCloseCode());
        var closeBuffer = new byte[256];
        await Assert.ThrowsAsync<WebSocketException>(async () => await client.ReceiveAsync(closeBuffer, cts.Token));
        await Record.ExceptionAsync(async () => await send.WaitAsync(cts.Token));
    }

    [Fact]
    public void Host_UsesTheOneHundredTwentySecondIdleTimeoutOfBunServeAndPingsInsideIt()
    {
        Assert.Equal(TimeSpan.FromSeconds(120), SocketHost.WebSocketIdleTimeout);
        Assert.InRange(SocketHost.WebSocketPingInterval, TimeSpan.FromSeconds(1), SocketHost.WebSocketIdleTimeout);
    }
}
