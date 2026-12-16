using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Dg.Daemon.Log;

namespace Dg.Daemon.Tests.Host;

public sealed class SocketHostFaultTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);
    private readonly string _root = Directory.CreateTempSubdirectory("dg-daemon-host-fault-").FullName;

    private readonly List<DaemonLogger> _loggers = [];

    public void Dispose()
    {
        foreach (var logger in _loggers)
            logger.FlushAsync().GetAwaiter().GetResult();
        Directory.Delete(_root, recursive: true);
    }

    private DaemonLogger NewLogger()
    {
        var logger = new DaemonLogger(Path.Combine(_root, "log"), TimeProvider.System);
        _loggers.Add(logger);
        return logger;
    }

    private sealed class ThrowingHandler : IDaemonHandler
    {
        public ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct) =>
            throw new InvalidOperationException("handler exploded");

        public ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct) => ValueTask.CompletedTask;
    }

    private string LogText()
    {
        var dir = Path.Combine(_root, "log");
        return Directory.Exists(dir) ? string.Concat(Directory.GetFiles(dir).Select(File.ReadAllText)) : "";
    }

    [Fact]
    public async Task Serve_HandlerThrows_AnswersFiveHundredAndLogsTheFaultThroughTheDaemonLogger()
    {
        var logger = NewLogger();
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(logger);
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(new ThrowingHandler(), stop.Token);

        var reply = await RawGetAsync(port);
        await logger.FlushAsync();
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 500", reply);
        Assert.Contains("X-Content-Type-Options: nosniff\r\n", reply, StringComparison.Ordinal);
        Assert.Contains("handler exploded", LogText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Serve_ListenerDisposedWhileAccepting_EndsWithoutFaulting()
    {
        var logger = NewLogger();
        var host = new SocketHost(logger);
        using var stop = new CancellationTokenSource();
        host.Bind(ServeHarness.FreePort());
        var serving = host.ServeAsync(new ThrowingHandler(), stop.Token);
        await Task.Delay(100, TestContext.Current.CancellationToken);

        await host.DisposeAsync();
        var failure = await Record.ExceptionAsync(() => serving.WaitAsync(Limit, TestContext.Current.CancellationToken));
        await stop.CancelAsync();

        Assert.Null(failure);
    }

    private sealed class BodyCapHandler(long cap) : IDaemonHandler
    {
        public async ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct)
        {
            var read = await request.BodySource!.ReadAsync(cap, 0, ct);
            return read.TooLarge ? HttpAnswers.PayloadTooLarge : DaemonResponse.Text(200, $"read {read.Bytes.Length}");
        }

        public ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct) => ValueTask.CompletedTask;
    }

    [Theory]
    [InlineData(0, "HTTP/1.1 200", "read 16")]
    [InlineData(1, "HTTP/1.1 413", "")]
    public async Task BodySource_ReadWithACap_ReadsABodyOfExactlyTheCapAndRefusesOneByteMore(int extra, string status, string body)
    {
        const int cap = 16;
        var logger = NewLogger();
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(logger);
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(new BodyCapHandler(cap), stop.Token);

        var reply = await RawPostAsync(port, new string('x', cap + extra));
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.StartsWith(status, reply, StringComparison.Ordinal);
        Assert.EndsWith(body, reply, StringComparison.Ordinal);
    }

    private sealed class HeadroomHandler(int headroom) : IDaemonHandler
    {
        public async ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct)
        {
            var read = await request.BodySource!.ReadAsync(long.MaxValue / 2, headroom, ct);
            var exact = MemoryMarshal.TryGetArray(read.Bytes, out var segment) && segment.Offset == 0 && segment.Array!.Length == read.Bytes.Length;
            var span = read.Bytes.Span;
            var zeroed = !span[..headroom].ContainsAnyExcept((byte)0);
            var body = !span[headroom..].ContainsAnyExcept((byte)'x');
            return DaemonResponse.Text(200, $"length {read.Bytes.Length} exact {exact} zeroed {zeroed} body {body}");
        }

        public ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct) => ValueTask.CompletedTask;
    }

    [Fact]
    public async Task BodySource_ReadWithHeadroom_FillsOneExactArrayAfterTheZeroedHeadroom()
    {
        const int headroom = 28;
        const int size = 300 * 1024;
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(NewLogger());
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(new HeadroomHandler(headroom), stop.Token);

        var reply = await RawPostAsync(port, new string('x', size));
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.EndsWith($"length {headroom + size} exact True zeroed True body True", reply, StringComparison.Ordinal);
    }

    private sealed class BodyBufferHandler(long cap, int headroom) : IDaemonHandler
    {
        public async ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct)
        {
            var read = await request.BodySource!.ReadAsync(cap, headroom, ct);
            if (read.TooLarge)
                return HttpAnswers.PayloadTooLarge;
            var span = read.Bytes.Span;
            var head = Convert.ToHexString(SHA256.HashData(span[..headroom]));
            var body = Convert.ToHexString(SHA256.HashData(span[headroom..]));
            return DaemonResponse.Text(200, $"{read.Bytes.Length} {head} {body}");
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

    private async Task<(int Status, string Text)> PostBytesAsync(IDaemonHandler handler, byte[] body)
    {
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(NewLogger());
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(handler, stop.Token);
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = Limit };

        using var response = await http.PostAsync($"http://127.0.0.1:{port}/x", new ByteArrayContent(body), TestContext.Current.CancellationToken);
        var text = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);
        return ((int)response.StatusCode, text);
    }

    [Fact]
    public async Task BodySource_ReadWithHeadroomOnAMebibyteBody_PlacesTheBodyAtTheHeadroomOffsetAndLeavesTheHeadroomUntouched()
    {
        const int headroom = 28;
        var body = Patterned(1024 * 1024);

        var (status, text) = await PostBytesAsync(new BodyBufferHandler(body.Length, headroom), body);

        Assert.Equal(200, status);
        Assert.Equal($"{headroom + body.Length} {Convert.ToHexString(SHA256.HashData(new byte[headroom]))} {Convert.ToHexString(SHA256.HashData(body))}", text);
    }

    [Fact]
    public async Task BodySource_ReadWithNoHeadroomOnAMebibyteBody_ReturnsTheBodyAlone()
    {
        var body = Patterned(1024 * 1024);

        var (status, text) = await PostBytesAsync(new BodyBufferHandler(body.Length, 0), body);

        Assert.Equal(200, status);
        Assert.Equal($"{body.Length} {Convert.ToHexString(SHA256.HashData([]))} {Convert.ToHexString(SHA256.HashData(body))}", text);
    }

    [Fact]
    public async Task BodySource_ReadWithHeadroomOverTheCap_AnswersOver()
    {
        var body = Patterned(1024 * 1024);

        var (status, _) = await PostBytesAsync(new BodyBufferHandler(body.Length - 1, 28), body);

        Assert.Equal(413, status);
    }

    private sealed class RouteTextCapHandler(long cap) : IDaemonHandler
    {
        public const string Text = "refused: body over the route cap";

        public async ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct)
        {
            var read = await request.BodySource!.ReadAsync(cap, 0, ct);
            return read.TooLarge ? DaemonResponse.Text(413, Text) : DaemonResponse.Text(200, $"read {read.Bytes.Length}");
        }

        public ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct) => ValueTask.CompletedTask;
    }

    [Fact]
    public async Task BodySource_AFullBodyOverTheAssetCap_GetsTheRouteAnswerIntactAfterTheDrain()
    {
        var cap = RepoPaths.ChatLimit("CHAT_MAX_ASSET_BYTES");
        var logger = NewLogger();
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(logger);
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(new RouteTextCapHandler(cap), stop.Token);
        using var http = new HttpClient(new HttpClientHandler { UseProxy = false }) { Timeout = Limit };

        using var response = await http.PostAsync(
            $"http://127.0.0.1:{port}/x",
            new ByteArrayContent(new byte[cap + 1]),
            TestContext.Current.CancellationToken
        );
        var text = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.Equal(413, (int)response.StatusCode);
        Assert.Equal(RouteTextCapHandler.Text, text);
    }

    [Fact]
    public async Task BodySource_DeclaredLengthFarAboveWhatTheClientSends_AllocatesFarBelowTheDeclaredSize()
    {
        const long declared = 512L * 1024 * 1024;
        const long ceiling = declared / 16;
        var logger = NewLogger();
        var port = ServeHarness.FreePort();
        await using var host = new SocketHost(logger);
        using var stop = new CancellationTokenSource();
        host.Bind(port);
        var serving = host.ServeAsync(new BodyCapHandler(declared), stop.Token);
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port, TestContext.Current.CancellationToken);
        var stream = client.GetStream();
        var head = $"POST /x HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {declared}\r\n\r\n0123456789";

        var before = GC.GetTotalAllocatedBytes(precise: true);
        await stream.WriteAsync(Encoding.Latin1.GetBytes(head), TestContext.Current.CancellationToken);
        client.Client.Shutdown(SocketShutdown.Send);
        var buffer = new byte[256];
        using var deadline = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        deadline.CancelAfter(Limit);
        while (await stream.ReadAsync(buffer, deadline.Token) > 0) { }
        var allocated = GC.GetTotalAllocatedBytes(precise: true) - before;
        await stop.CancelAsync();
        await serving.WaitAsync(Limit, TestContext.Current.CancellationToken);

        Assert.True(allocated < ceiling, $"allocated {allocated} bytes for a declared body of {declared}");
    }

    private static async Task<string> RawPostAsync(int port, string payload)
    {
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port);
        var stream = client.GetStream();
        var head = $"POST /x HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nContent-Length: {payload.Length}\r\nConnection: close\r\n\r\n{payload}";
        await stream.WriteAsync(Encoding.Latin1.GetBytes(head));
        var reply = new StringBuilder();
        var buffer = new byte[4096];
        int read;
        while ((read = await stream.ReadAsync(buffer)) > 0)
            reply.Append(Encoding.Latin1.GetString(buffer, 0, read));
        return reply.ToString();
    }

    private static async Task<string> RawGetAsync(int port)
    {
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, port);
        var stream = client.GetStream();
        await stream.WriteAsync(Encoding.Latin1.GetBytes($"GET /x HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\n\r\n"));
        var reply = new StringBuilder();
        var buffer = new byte[4096];
        int read;
        while ((read = await stream.ReadAsync(buffer)) > 0)
            reply.Append(Encoding.Latin1.GetString(buffer, 0, read));
        return reply.ToString();
    }
}
