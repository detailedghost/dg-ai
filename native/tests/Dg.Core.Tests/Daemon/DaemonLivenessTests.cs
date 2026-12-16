using System.Diagnostics;
using System.Net;
using System.Net.Sockets;
using System.Text;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class DaemonLivenessTests
{
    private static DaemonHandle HandleOn(int port, string instanceId = "instance-a") =>
        new(1, port, instanceId, new DaemonVersions("1.0.0", 1));

    private static LoopbackResponse Json(int status, string body) => new(status, Encoding.UTF8.GetBytes(body));

    [Theory]
    [InlineData(1.5)]
    [InlineData(0)]
    [InlineData(65536)]
    [InlineData(-1)]
    public async Task IsLiveAsync_PortNotAnIntegerFromOneTo65535_ReturnsFalseWithoutRequest(double port)
    {
        var client = new FakeLoopback(Json(200, """{"instanceId":"instance-a"}"""));
        var handle = new DaemonHandle(1, port, "instance-a", new DaemonVersions("1.0.0", 1));

        var live = await DaemonLiveness.IsLiveAsync(handle, client, TestContext.Current.CancellationToken);

        Assert.False(live);
        Assert.Empty(client.Calls);
    }

    [Fact]
    public async Task IsLiveAsync_EqualInstanceId_RequestsHealthzWithLoopbackHostAndTheDefaultTimeout()
    {
        var client = new FakeLoopback(Json(200, """{"instanceId":"instance-a"}"""));

        var live = await DaemonLiveness.IsLiveAsync(HandleOn(4711), client, TestContext.Current.CancellationToken);

        Assert.True(live);
        var call = Assert.Single(client.Calls);
        Assert.Equal(4711, call.Port);
        Assert.Equal("/healthz", call.Path);
        Assert.Equal("127.0.0.1:4711", call.HostHeader);
        Assert.Equal(TimeSpan.FromMilliseconds(1500), call.Timeout);
        Assert.Equal(TimeSpan.FromMilliseconds(1500), DaemonLiveness.Timeout);
    }

    [Theory]
    [InlineData(200, """{"instanceId":"instance-b"}""")]
    [InlineData(200, """{"instanceId":7}""")]
    [InlineData(200, """{}""")]
    [InlineData(200, """[]""")]
    [InlineData(200, "not json")]
    [InlineData(200, "")]
    [InlineData(404, """{"instanceId":"instance-a"}""")]
    [InlineData(500, """{"instanceId":"instance-a"}""")]
    [InlineData(301, """{"instanceId":"instance-a"}""")]
    public async Task IsLiveAsync_AnswerThatIsNotA2xxWithTheSameInstanceId_IsFalse(int status, string body)
    {
        var client = new FakeLoopback(Json(status, body));

        Assert.False(await DaemonLiveness.IsLiveAsync(HandleOn(4711), client, TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData(204)]
    [InlineData(299)]
    public async Task IsLiveAsync_Other2xxStatusWithTheSameInstanceId_IsTrue(int status)
    {
        var client = new FakeLoopback(Json(status, """{"instanceId":"instance-a"}"""));

        Assert.True(await DaemonLiveness.IsLiveAsync(HandleOn(4711), client, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_ClientThrows_IsFalse()
    {
        var client = new FakeLoopback(new SocketException((int)SocketError.ConnectionRefused));

        Assert.False(await DaemonLiveness.IsLiveAsync(HandleOn(4711), client, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_ListenerAnswersOnTheRealSocket_SendsTheLoopbackHostHeader()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var request = Serve(listener, """{"instanceId":"instance-a"}""");

        var live = await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken);

        Assert.True(live);
        var text = await request;
        Assert.StartsWith("GET /healthz HTTP/1.1\r\n", text, StringComparison.Ordinal);
        Assert.Contains($"\r\nHost: 127.0.0.1:{port}\r\n", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task IsLiveAsync_RealListenerWithAnotherInstanceId_IsFalse()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        _ = Serve(listener, """{"instanceId":"instance-z"}""");

        Assert.False(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_NothingListens_IsFalse()
    {
        var port = FreePort();

        Assert.False(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_ListenerNeverAnswers_IsFalseAfterAboutTheTimeout()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        var accepted = listener.AcceptTcpClientAsync(TestContext.Current.CancellationToken);
        var clock = Stopwatch.StartNew();

        var live = await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken);

        GC.KeepAlive(accepted);
        Assert.False(live);
        Assert.InRange(clock.Elapsed, TimeSpan.FromMilliseconds(1000), TimeSpan.FromSeconds(6));
    }

    private static int FreePort()
    {
        using var probe = new TcpListener(IPAddress.Loopback, 0);
        probe.Start();
        return ((IPEndPoint)probe.LocalEndpoint).Port;
    }

    private static async Task<string> Serve(TcpListener listener, string body)
    {
        using var client = await listener.AcceptTcpClientAsync(TestContext.Current.CancellationToken);
        var stream = client.GetStream();
        var buffer = new byte[4096];
        var received = new StringBuilder();
        while (!received.ToString().Contains("\r\n\r\n", StringComparison.Ordinal))
        {
            var read = await stream.ReadAsync(buffer, TestContext.Current.CancellationToken);
            if (read == 0)
                break;
            received.Append(Encoding.ASCII.GetString(buffer, 0, read));
        }
        var payload = Encoding.UTF8.GetBytes(body);
        var head = Encoding.ASCII.GetBytes(
            $"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {payload.Length}\r\nConnection: close\r\n\r\n"
        );
        await stream.WriteAsync(head, TestContext.Current.CancellationToken);
        await stream.WriteAsync(payload, TestContext.Current.CancellationToken);
        await stream.FlushAsync(TestContext.Current.CancellationToken);
        return received.ToString();
    }

    private sealed record Call(int Port, string Path, string HostHeader, TimeSpan Timeout);

    private sealed class FakeLoopback : ILoopbackHttp
    {
        private readonly LoopbackResponse? _response;
        private readonly Exception? _failure;

        public FakeLoopback(LoopbackResponse response) => _response = response;

        public FakeLoopback(Exception failure) => _failure = failure;

        public List<Call> Calls { get; } = [];

        public Task<LoopbackResponse> GetAsync(
            int port,
            string path,
            string hostHeader,
            TimeSpan timeout,
            CancellationToken cancellationToken
        )
        {
            Calls.Add(new Call(port, path, hostHeader, timeout));
            return _failure is not null ? Task.FromException<LoopbackResponse>(_failure) : Task.FromResult(_response!);
        }
    }

    [Fact]
    public async Task IsLiveAsync_RealListenerAnswers404WithTheSameInstanceId_IsFalse()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        const string body = """{"instanceId":"instance-a"}""";
        _ = ServeRaw(listener, [$"HTTP/1.1 404 Not Found\r\nContent-Length: {body.Length}\r\nConnection: close\r\n\r\n{body}"]);

        Assert.False(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData("garbage without any header end")]
    [InlineData("HTTP/1.1\r\n\r\n")]
    [InlineData("HTTP/1.1 abc\r\n\r\n{\"instanceId\":\"instance-a\"}")]
    [InlineData("")]
    public async Task IsLiveAsync_RealListenerSendsAMalformedAnswer_IsFalse(string answer)
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        _ = ServeRaw(listener, [answer]);

        Assert.False(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_RealListenerSplitsHeadAndContentLengthBody_IsTrue()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        const string body = """{"instanceId":"instance-a"}""";
        _ = ServeRaw(
            listener,
            [$"HTTP/1.1 200 OK\r\nContent-Length: {body.Length}\r\n\r\n", body[..9], body[9..]],
            pause: TimeSpan.FromMilliseconds(60)
        );

        Assert.True(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_RealListenerAnswersWithoutContentLength_ReadsTheBodyToEndOfStream()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        _ = ServeRaw(listener, ["HTTP/1.1 200 OK\r\nConnection: close\r\n\r\n", """{"instanceId":"instance-a"}"""]);

        Assert.True(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task IsLiveAsync_RealListenerSendsBytesPastTheContentLength_IgnoresThem()
    {
        using var listener = new TcpListener(IPAddress.Loopback, 0);
        listener.Start();
        var port = ((IPEndPoint)listener.LocalEndpoint).Port;
        const string body = """{"instanceId":"instance-a"}""";
        _ = ServeRaw(listener, [$"HTTP/1.1 200 OK\r\ncontent-length: {body.Length}\r\n\r\n{body}trailing junk"]);

        Assert.True(await DaemonLiveness.IsLiveAsync(HandleOn(port), null, TestContext.Current.CancellationToken));
    }

    private static async Task ServeRaw(TcpListener listener, string[] chunks, TimeSpan pause = default)
    {
        using var client = await listener.AcceptTcpClientAsync(TestContext.Current.CancellationToken);
        var stream = client.GetStream();
        var buffer = new byte[4096];
        var received = new StringBuilder();
        while (!received.ToString().Contains("\r\n\r\n", StringComparison.Ordinal))
        {
            var read = await stream.ReadAsync(buffer, TestContext.Current.CancellationToken);
            if (read == 0)
                break;
            received.Append(Encoding.ASCII.GetString(buffer, 0, read));
        }
        foreach (var chunk in chunks)
        {
            if (chunk.Length > 0)
                await stream.WriteAsync(Encoding.UTF8.GetBytes(chunk), TestContext.Current.CancellationToken);
            await stream.FlushAsync(TestContext.Current.CancellationToken);
            if (pause > TimeSpan.Zero)
                await Task.Delay(pause, TestContext.Current.CancellationToken);
        }
    }
}
