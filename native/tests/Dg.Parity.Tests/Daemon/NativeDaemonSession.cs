using System.Net.Http;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Threading.Channels;
using Dg.Core.Daemon;
using Dg.Core.Paths;

namespace Dg.Parity.Tests.Daemon;

internal sealed class NativeDaemonSession : IAsyncDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);

    private readonly NativeHome _home;
    private readonly Channel<JsonElement> _frames = Channel.CreateUnbounded<JsonElement>();
    private readonly HttpClient _http = new() { Timeout = TimeSpan.FromSeconds(30) };
    private ClientWebSocket? _cli;
    private Task _reader = Task.CompletedTask;
    private long _request;

    private NativeDaemonSession(NativeHome home, RunningDaemon daemon, int port, string sessionId, string token)
    {
        _home = home;
        Daemon = daemon;
        Port = port;
        SessionId = sessionId;
        Token = token;
    }

    public RunningDaemon Daemon { get; }

    public int Port { get; }

    public string SessionId { get; }

    public string Token { get; }

    public DgPaths Paths => _home.Paths;

    public List<JsonElement> Seen { get; } = [];

    public static async Task<NativeDaemonSession> StartAsync(NativeHome home, string keySource = "file")
    {
        var port = NativeHome.FreePort();
        var daemon = home.Start(port, keySource: keySource);
        await daemon.WaitForPidFileAsync(home.Paths.PidPath);
        var owner = OwnerToken.Read(home.Paths) ?? throw new InvalidOperationException("the daemon wrote no owner token");
        using var http = new HttpClient { Timeout = TimeSpan.FromSeconds(30) };
        using var request = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{port}/start")
        {
            Content = new StringContent("""{"cwd":"/tmp","role":"agent","agentIdentity":"claude"}""", Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-Dg-Owner-Token", owner);
        using var response = await http.SendAsync(request, TestContext.Current.CancellationToken);
        var text = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        Assert.True(response.IsSuccessStatusCode, text);
        using var body = JsonDocument.Parse(text);
        var session = new NativeDaemonSession(home, daemon, port, body.RootElement.GetProperty("sessionId").GetString()!, body.RootElement.GetProperty("token").GetString()!);
        await session.ConnectAsync();
        return session;
    }

    private async Task ConnectAsync()
    {
        var socket = new ClientWebSocket();
        socket.Options.Proxy = null;
        socket.Options.SetRequestHeader("X-Dg-Session-Id", SessionId);
        socket.Options.SetRequestHeader("X-Dg-Session-Token", Token);
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{Port}/cli"), TestContext.Current.CancellationToken);
        _cli = socket;
        _reader = Task.Run(() => ReadLoopAsync(socket));
    }

    private async Task ReadLoopAsync(ClientWebSocket socket)
    {
        var buffer = new byte[64 * 1024];
        try
        {
            while (socket.State == WebSocketState.Open)
            {
                using var message = new MemoryStream();
                WebSocketReceiveResult received;
                do
                {
                    received = await socket.ReceiveAsync(buffer, CancellationToken.None);
                    message.Write(buffer, 0, received.Count);
                }
                while (!received.EndOfMessage);
                if (received.MessageType == WebSocketMessageType.Close)
                    break;
                _frames.Writer.TryWrite(JsonDocument.Parse(message.ToArray()).RootElement.Clone());
            }
        }
        catch (Exception ex) when (ex is WebSocketException or OperationCanceledException or ObjectDisposedException) { }
        finally
        {
            _frames.Writer.TryComplete();
        }
    }

    public JsonObject Frame(string operation, JsonObject? fields = null)
    {
        var frame = new JsonObject
        {
            ["type"] = "cli-credentials-request",
            ["requestId"] = $"req-{Interlocked.Increment(ref _request)}",
            ["operation"] = operation,
        };
        foreach (var (key, value) in fields ?? new JsonObject())
            frame[key] = value?.DeepClone();
        return frame;
    }

    public async Task SendAsync(JsonObject frame) =>
        await _cli!.SendAsync(Encoding.UTF8.GetBytes(frame.ToJsonString()), WebSocketMessageType.Text, true, TestContext.Current.CancellationToken);

    public async Task<JsonElement> CallAsync(string operation, JsonObject? fields = null)
    {
        var frame = Frame(operation, fields);
        await SendAsync(frame);
        return await ResultAsync(frame["requestId"]!.GetValue<string>());
    }

    public async Task<JsonElement> ResultAsync(string requestId)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        timeout.CancelAfter(Limit);
        await foreach (var frame in _frames.Reader.ReadAllAsync(timeout.Token))
        {
            Seen.Add(frame);
            if (frame.GetProperty("type").GetString() == "cli-credentials-result" && frame.GetProperty("requestId").GetString() == requestId)
                return frame;
        }
        throw new InvalidOperationException($"the socket closed before the result of {requestId}");
    }

    public async Task<JsonElement> RelayResultAsync(string type, string requestId)
    {
        using var timeout = CancellationTokenSource.CreateLinkedTokenSource(TestContext.Current.CancellationToken);
        timeout.CancelAfter(Limit);
        await foreach (var frame in _frames.Reader.ReadAllAsync(timeout.Token))
        {
            Seen.Add(frame);
            if (frame.GetProperty("type").GetString() == type && frame.GetProperty("requestId").GetString() == requestId)
                return frame;
        }
        throw new InvalidOperationException($"the socket closed before the {type} of {requestId}");
    }

    public string Output(string requestId, string stream) =>
        string.Concat(
            Seen
                .Where(frame => frame.GetProperty("type").GetString() == "cli-credentials-exec-output" && frame.GetProperty("requestId").GetString() == requestId && frame.GetProperty("stream").GetString() == stream)
                .Select(frame => frame.GetProperty("data").GetString())
        );

    public int OutputFrames(string requestId) =>
        Seen.Count(frame => frame.GetProperty("type").GetString() == "cli-credentials-exec-output" && frame.GetProperty("requestId").GetString() == requestId);

    public async Task<JsonElement> SetAsync(string name, string value, string meta = "{}") =>
        await CallAsync("set", new JsonObject { ["name"] = name, ["value"] = value, ["meta"] = JsonNode.Parse(meta) });

    public async Task<string> GrantTokenAsync(string prefix)
    {
        var granted = await CallAsync("grant", new JsonObject { ["prefix"] = prefix });
        Assert.True(granted.GetProperty("ok").GetBoolean(), granted.GetRawText());
        return (await File.ReadAllTextAsync(Path.Combine(Paths.GrantsDir, $"{prefix}.token"), TestContext.Current.CancellationToken)).Trim();
    }

    public async Task<ClientWebSocket> OpenGrantSocketAsync(string prefix, string token)
    {
        var socket = new ClientWebSocket();
        socket.Options.Proxy = null;
        socket.Options.SetRequestHeader("X-Dg-Grant-Prefix", prefix);
        socket.Options.SetRequestHeader("X-Dg-Grant-Token", token);
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{Port}/cli"), TestContext.Current.CancellationToken);
        return socket;
    }

    public async Task<(int Status, string ContentType, string Body, HttpResponseMessage Raw)> HttpAsync(
        string method,
        string path,
        string? body = null,
        IReadOnlyDictionary<string, string>? headers = null,
        string? contentType = "application/json"
    )
    {
        var request = new HttpRequestMessage(new HttpMethod(method), $"http://127.0.0.1:{Port}{path}");
        if (body is not null && method is "POST" or "PUT" or "DELETE")
        {
            request.Content = new StringContent(body, Encoding.UTF8);
            request.Content.Headers.Remove("Content-Type");
            if (contentType is not null)
                request.Content.Headers.TryAddWithoutValidation("Content-Type", contentType);
        }
        foreach (var (name, value) in headers ?? new Dictionary<string, string>())
            request.Headers.TryAddWithoutValidation(name, value);
        var response = await _http.SendAsync(request, TestContext.Current.CancellationToken);
        var text = await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken);
        return ((int)response.StatusCode, response.Content.Headers.ContentType?.ToString() ?? "", text, response);
    }

    public string ReadLog() =>
        string.Concat(
            Directory.Exists(Paths.LogDir)
                ? Directory.GetFiles(Paths.LogDir).Select(File.ReadAllText)
                : []
        );

    public async Task CloseCliAsync()
    {
        if (_cli is { State: WebSocketState.Open })
        {
            try
            {
                await _cli.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "done", CancellationToken.None);
            }
            catch (WebSocketException) { }
        }
        _cli?.Dispose();
        _cli = null;
    }

    public async ValueTask DisposeAsync()
    {
        await CloseCliAsync();
        _http.Dispose();
        await _reader.WaitAsync(TimeSpan.FromSeconds(5)).ContinueWith(_ => { }, TaskScheduler.Default);
    }
}
