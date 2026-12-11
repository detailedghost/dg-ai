using System.Net.WebSockets;
using System.Text;

namespace Dg.Daemon.Tests.Host;

public sealed class WebSocketEchoTests(ServeHarness serve) : IClassFixture<ServeHarness>
{
    [Fact]
    public async Task Ws_TextFrame_IsEchoedBack()
    {
        const string frame = "hello daemon é";
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        using var socket = new ClientWebSocket();
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{serve.Port}/ws"), cts.Token);

        await socket.SendAsync(Encoding.UTF8.GetBytes(frame), WebSocketMessageType.Text, true, cts.Token);
        var buffer = new byte[256];
        var received = await socket.ReceiveAsync(buffer, cts.Token);

        Assert.Equal(WebSocketMessageType.Text, received.MessageType);
        Assert.True(received.EndOfMessage);
        Assert.Equal(frame, Encoding.UTF8.GetString(buffer, 0, received.Count));
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", cts.Token);
    }
}
