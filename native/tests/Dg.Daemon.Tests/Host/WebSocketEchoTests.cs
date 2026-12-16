using System.Net.WebSockets;
using System.Text;

namespace Dg.Daemon.Tests.Host;

public sealed class WebSocketEchoTests : IAsyncLifetime
{
    private readonly CancellationTokenSource _stop = new();
    private readonly SocketHost _host = new();
    private Task _serving = Task.CompletedTask;

    private sealed class EchoHandler : IDaemonHandler
    {
        public ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct) =>
            ValueTask.FromResult(request.Path == "/ws" ? DaemonResponse.Upgrade() : DaemonResponse.Empty(404));

        public async ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct)
        {
            while (await socket.ReceiveTextAsync(ct) is { } frame)
                await socket.SendTextAsync(frame, ct);
        }
    }

    private int Port { get; } = ServeHarness.FreePort();

    public ValueTask InitializeAsync()
    {
        _host.Bind(Port);
        _serving = _host.ServeAsync(new EchoHandler(), _stop.Token);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync();
        await _serving.WaitAsync(TimeSpan.FromSeconds(15));
        await _host.DisposeAsync();
        _stop.Dispose();
    }

    [Fact]
    public async Task Ws_TextFrame_IsEchoedBack()
    {
        const string frame = "hello daemon é";
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        using var socket = new ClientWebSocket();
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{Port}/ws"), cts.Token);

        await socket.SendAsync(Encoding.UTF8.GetBytes(frame), WebSocketMessageType.Text, true, cts.Token);
        var buffer = new byte[256];
        var received = await socket.ReceiveAsync(buffer, cts.Token);

        Assert.Equal(WebSocketMessageType.Text, received.MessageType);
        Assert.True(received.EndOfMessage);
        Assert.Equal(frame, Encoding.UTF8.GetString(buffer, 0, received.Count));
        await socket.CloseAsync(WebSocketCloseStatus.NormalClosure, "done", cts.Token);
    }

    [Fact]
    public async Task Ws_UpgradeWithoutKey_Returns400()
    {
        using var client = new System.Net.Sockets.TcpClient();
        await client.ConnectAsync(System.Net.IPAddress.Loopback, Port, TestContext.Current.CancellationToken);
        var stream = client.GetStream();
        var request =
            $"GET /ws HTTP/1.1\r\nHost: 127.0.0.1:{Port}\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Version: 13\r\n\r\n";
        await stream.WriteAsync(Encoding.Latin1.GetBytes(request), TestContext.Current.CancellationToken);
        var buffer = new byte[256];
        var read = await stream.ReadAsync(buffer, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 400", Encoding.Latin1.GetString(buffer, 0, read));
    }

    [Fact]
    public async Task Ws_UpgradedSocketsPastTheHttpAdmissionCap_DoNotBlockLaterRequests()
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        var sockets = new List<ClientWebSocket>();
        try
        {
            for (var i = 0; i < 70; i++)
            {
                var socket = new ClientWebSocket();
                sockets.Add(socket);
                await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{Port}/ws"), cts.Token);
            }

            using var client = new System.Net.Sockets.TcpClient();
            await client.ConnectAsync(System.Net.IPAddress.Loopback, Port, cts.Token);
            var stream = client.GetStream();
            await stream.WriteAsync(Encoding.Latin1.GetBytes($"GET /other HTTP/1.1\r\nHost: 127.0.0.1:{Port}\r\n\r\n"), cts.Token);
            var buffer = new byte[256];
            var read = await stream.ReadAsync(buffer, cts.Token);

            Assert.StartsWith("HTTP/1.1 404", Encoding.Latin1.GetString(buffer, 0, read));
        }
        finally
        {
            foreach (var socket in sockets)
                socket.Dispose();
        }
    }
}
