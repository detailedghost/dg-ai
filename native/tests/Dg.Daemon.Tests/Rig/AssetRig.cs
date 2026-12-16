using System.Net;
using System.Net.Http.Headers;
using System.Net.Sockets;
using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Core.Daemon;
using Dg.Core.Paths;
using Dg.Daemon.Tests.Host;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Rig;

internal sealed record AssetSession(string Id, Secret Token);

internal sealed record RawReply(int Status, IReadOnlyDictionary<string, string> Headers, byte[] Body)
{
    public string Text => Encoding.UTF8.GetString(Body);

    public string? Header(string name) => Headers.TryGetValue(name, out var value) ? value : null;
}

internal sealed class WsClient(ClientWebSocket socket) : IAsyncDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(10);
    private readonly List<JsonElement> _seen = [];

    public static async Task<WsClient> ConnectAsync(int port, string path, IReadOnlyDictionary<string, string> headers)
    {
        var socket = new ClientWebSocket();
        socket.Options.Proxy = null;
        foreach (var (name, value) in headers)
            socket.Options.SetRequestHeader(name, value);
        using var cts = new CancellationTokenSource(Limit);
        await socket.ConnectAsync(new Uri($"ws://127.0.0.1:{port}{path}"), cts.Token);
        return new WsClient(socket);
    }

    public async Task SendAsync(JsonObject frame)
    {
        using var cts = new CancellationTokenSource(Limit);
        await socket.SendAsync(Encoding.UTF8.GetBytes(frame.ToJsonString()), WebSocketMessageType.Text, true, cts.Token);
    }

    public async Task<JsonElement> WaitAsync(Func<JsonElement, bool> match)
    {
        using var cts = new CancellationTokenSource(Limit);
        var buffer = new byte[64 * 1024];
        while (true)
        {
            if (_seen.FindIndex(frame => match(frame)) is var found and >= 0)
                return _seen[found];
            using var message = new MemoryStream();
            WebSocketReceiveResult received;
            do
            {
                received = await socket.ReceiveAsync(buffer, cts.Token);
                message.Write(buffer, 0, received.Count);
            }
            while (!received.EndOfMessage);
            if (received.MessageType == WebSocketMessageType.Close)
                throw new InvalidOperationException("the socket closed before the awaited frame");
            _seen.Add(JsonDocument.Parse(message.ToArray()).RootElement.Clone());
        }
    }

    public async ValueTask DisposeAsync()
    {
        try
        {
            if (socket.State == WebSocketState.Open)
                await socket.CloseOutputAsync(WebSocketCloseStatus.NormalClosure, "done", CancellationToken.None);
        }
        catch (WebSocketException) { }
        socket.Dispose();
    }
}

internal sealed class AssetRig : IAsyncDisposable
{
    public const string ExtensionOrigin = "chrome-extension://gnjpjelfpbmfphhloebocaafhkfmflhd";
    public const string FilenameHeader = "X-Dg-Filename";
    public const string SessionIdHeader = "X-Dg-Session-Id";
    public const string SessionTokenHeader = "X-Dg-Session-Token";
    public const string Uuid = "9f2c1b40-6a7d-4e58-9b31-0c5d8e2a71f4";
    public static readonly byte[] Png = [0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 0xff, 0x00, 0xc0];

    private readonly HttpClient _http = new(new HttpClientHandler { UseProxy = false }) { Timeout = TimeSpan.FromSeconds(60) };

    private AssetRig(ServeRun run)
    {
        Run = run;
        Paths = DgPaths.Resolve(DgPathSeams.Current(run.Env)).GetOrThrow();
    }

    public ServeRun Run { get; }

    public DgPaths Paths { get; }

    public int Port => Run.Port;

    public string DefaultRoot => Path.Combine(Paths.AssetsDir, "dg-assets");

    public string DbPath => Paths.DbPath;

    public static AssetRig Prepare(Action<Dictionary<string, string?>>? tweak = null) => new(new ServeRun(tweak: tweak, start: false));

    public static async Task<AssetRig> StartAsync(Action<Dictionary<string, string?>>? tweak = null)
    {
        var rig = Prepare(tweak);
        await rig.BootAsync();
        return rig;
    }

    public async Task BootAsync()
    {
        Run.Start();
        await Run.WaitForPidFileAsync();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(30));
        while (true)
        {
            try
            {
                if ((await Run.GetAsync("/healthz")).Contains("dg-daemon", StringComparison.Ordinal))
                    return;
            }
            catch (HttpRequestException) { }
            await Task.Delay(25, cts.Token);
        }
    }

    public async Task<AssetSession> StartSessionAsync()
    {
        var owner = OwnerToken.Read(Paths) ?? throw new InvalidOperationException("the daemon wrote no owner token");
        using var request = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{Port}/start")
        {
            Content = new StringContent("""{"cwd":"/tmp","role":"agent","agentIdentity":"claude"}""", Encoding.UTF8, "application/json"),
        };
        request.Headers.Add("X-Dg-Owner-Token", owner);
        using var response = await _http.SendAsync(request);
        var text = await response.Content.ReadAsStringAsync();
        Assert.True(response.IsSuccessStatusCode, text);
        using var body = JsonDocument.Parse(text);
        return new AssetSession(body.RootElement.GetProperty("sessionId").GetString()!, new Secret(body.RootElement.GetProperty("token").GetString()!));
    }

    public static UnixFileMode ModeOf(string path) => OperatingSystem.IsWindows() ? UnixFileMode.None : File.GetUnixFileMode(path);

    public static void SetMode(string path, UnixFileMode mode)
    {
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, mode);
    }

    public static string EncodeName(string name) => Uri.EscapeDataString(name);

    public Dictionary<string, string> Credentials(AssetSession session, string? filename = null)
    {
        var headers = new Dictionary<string, string> { [SessionIdHeader] = session.Id, [SessionTokenHeader] = session.Token.Reveal() };
        if (filename is not null)
            headers[FilenameHeader] = EncodeName(filename);
        return headers;
    }

    public async Task<RawReply> SendAsync(
        string method,
        string path,
        IReadOnlyDictionary<string, string>? headers = null,
        byte[]? body = null,
        int chunkBytes = 0
    )
    {
        using var request = new HttpRequestMessage(new HttpMethod(method), $"http://127.0.0.1:{Port}{path}");
        if (body is not null && chunkBytes > 0)
        {
            request.Content = new StreamContent(new MemoryStream(body), chunkBytes);
            request.Headers.TransferEncodingChunked = true;
        }
        else if (body is not null)
            request.Content = new ByteArrayContent(body);
        foreach (var (name, value) in headers ?? new Dictionary<string, string>())
            request.Headers.TryAddWithoutValidation(name, value);
        using var response = await _http.SendAsync(request);
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var header in response.Headers.Concat(response.Content.Headers))
            map[header.Key] = string.Join(", ", header.Value);
        return new RawReply((int)response.StatusCode, map, await response.Content.ReadAsByteArrayAsync());
    }

    public async Task<RawReply> RawAsync(
        string method,
        string target,
        IReadOnlyDictionary<string, string>? headers = null,
        string framing = "Content-Length: 0",
        string payload = ""
    )
    {
        using var client = new TcpClient();
        await client.ConnectAsync(IPAddress.Loopback, Port);
        var request = new StringBuilder($"{method} {target} HTTP/1.1\r\nHost: 127.0.0.1:{Port}\r\nConnection: close\r\n{framing}\r\n");
        foreach (var (name, value) in headers ?? new Dictionary<string, string>())
            request.Append(name).Append(": ").Append(value).Append("\r\n");
        request.Append("\r\n").Append(payload);
        var stream = client.GetStream();
        await stream.WriteAsync(Encoding.Latin1.GetBytes(request.ToString()));
        using var all = new MemoryStream();
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(15));
        await stream.CopyToAsync(all, cts.Token);
        var bytes = all.ToArray();
        var split = Encoding.Latin1.GetString(bytes).IndexOf("\r\n\r\n", StringComparison.Ordinal);
        var head = Encoding.Latin1.GetString(bytes, 0, split).Split("\r\n");
        var map = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
        foreach (var line in head.Skip(1))
        {
            var colon = line.IndexOf(':', StringComparison.Ordinal);
            map[line[..colon]] = line[(colon + 1)..].Trim();
        }
        return new RawReply(int.Parse(head[0].Split(' ')[1], System.Globalization.CultureInfo.InvariantCulture), map, bytes[(split + 4)..]);
    }

    public async Task<string> UploadAsync(AssetSession session, string filename, byte[] bytes)
    {
        var reply = await SendAsync("POST", "/assets", Credentials(session, filename), bytes);
        Assert.Equal(200, reply.Status);
        return JsonDocument.Parse(reply.Body).RootElement.GetProperty("assetId").GetString()!;
    }

    public Task<RawReply> GetAsync(AssetSession session, string assetId) =>
        SendAsync("GET", $"/assets/{Uri.EscapeDataString(assetId)}", Credentials(session));

    public string StagedPath(AssetSession session, string assetId, string? root = null) => Path.Combine(root ?? DefaultRoot, session.Id, assetId);

    public Task<WsClient> OpenCliAsync(AssetSession session) =>
        WsClient.ConnectAsync(Port, "/cli", new Dictionary<string, string> { [SessionIdHeader] = session.Id, [SessionTokenHeader] = session.Token.Reveal() });

    public Task<WsClient> OpenPageAsync() =>
        WsClient.ConnectAsync(Port, "/ws", new Dictionary<string, string> { ["Origin"] = ExtensionOrigin });

    public async Task CloseSessionAsync(AssetSession session)
    {
        await using var cli = await OpenCliAsync(session);
        await cli.SendAsync(
            new JsonObject
            {
                ["type"] = "session-close",
                ["sessionId"] = session.Id,
                ["token"] = session.Token.Reveal(),
                ["protocolVersion"] = Dg.Daemon.Wire.ChatFormat.ProtocolVersion,
            }
        );
        await cli.WaitAsync(frame => frame.GetProperty("type").GetString() == "session-closed");
    }

    public async Task<JsonElement> ConfigAsync(AssetSession session, string type, string? value = null)
    {
        await using var page = await OpenPageAsync();
        var frame = new JsonObject
        {
            ["type"] = type,
            ["sessionId"] = session.Id,
            ["token"] = session.Token.Reveal(),
            ["protocolVersion"] = Dg.Daemon.Wire.ChatFormat.ProtocolVersion,
            ["key"] = "assetDirectory",
        };
        if (value is not null)
            frame["value"] = value;
        await page.SendAsync(new JsonObject
        {
            ["type"] = "connect",
            ["sessionId"] = session.Id,
            ["token"] = session.Token.Reveal(),
            ["protocolVersion"] = Dg.Daemon.Wire.ChatFormat.ProtocolVersion,
        });
        await page.SendAsync(frame);
        return await page.WaitAsync(found => found.GetProperty("type").GetString() == "config-result" && found.TryGetProperty("key", out var key) && key.GetString() == "assetDirectory");
    }

    public static async Task WaitForAsync(Func<bool> condition, string what)
    {
        using var cts = new CancellationTokenSource(TimeSpan.FromSeconds(10));
        while (!condition())
        {
            if (cts.IsCancellationRequested)
                throw new TimeoutException($"timed out waiting for {what}");
            await Task.Delay(25);
        }
    }

    public async ValueTask DisposeAsync()
    {
        _http.Dispose();
        await Run.DisposeAsync();
    }
}
