using System.Text;
using System.Text.Json.Nodes;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Rig;

internal sealed class WsHostDriver : IWsDriver
{
    private readonly InMemoryHttpHost _host = new();
    private readonly ServeRun _run;
    private readonly Dictionary<string, InMemorySocket> _sockets = new(StringComparer.Ordinal);
    private readonly string _root = Directory.CreateTempSubdirectory("dg-ws-host-").FullName;

    private WsHostDriver(JsonNode scenario)
    {
        _run = ServeSessions.NewRun(
            env =>
            {
                foreach (var (key, value) in scenario["env"]?.AsObject() ?? new JsonObject())
                {
                    var resolved = value!.GetValue<string>().Replace("@@cwd@@", _root, StringComparison.Ordinal);
                    env[key] = key == "PATH" ? $"{resolved}{Path.PathSeparator}{env.GetValueOrDefault(key)}" : resolved;
                }
            },
            start: false,
            host: _host
        );
        ConfigPath = ServeSessions.PathsOf(_run).DaemonConfigPath;
    }

    public WsBinding Binding { get; private set; } = null!;

    public string ConfigPath { get; }

    public static async Task<WsHostDriver> StartAsync(JsonNode scenario)
    {
        var driver = new WsHostDriver(scenario);
        var run = driver._run;
        var scratch = new WsBinding(run.Port, "", driver._root, "");
        if (scenario["config"] is { } config)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(driver.ConfigPath)!);
            File.WriteAllText(driver.ConfigPath, scratch.Resolve(config)!.ToJsonString());
        }
        run.Start();
        await run.WaitForPidFileAsync();
        var owner = ServeSessions.OwnerOf(run);
        driver.Binding = new WsBinding(run.Port, owner, driver._root, "");
        var health = await driver.HttpAsync("GET", "/healthz", new Dictionary<string, string>(), null);
        var daemonId = JsonNode.Parse(health.Text)!["daemonId"]!.GetValue<string>();
        driver.Binding = new WsBinding(run.Port, owner, driver._root, daemonId);
        return driver;
    }

    private DaemonRequest Head(string method, string path, string query, IReadOnlyDictionary<string, string> headers, byte[] body)
    {
        var all = new Dictionary<string, string>(headers, StringComparer.OrdinalIgnoreCase);
        all.TryAdd("Host", $"127.0.0.1:{_run.Port}");
        return new DaemonRequest(method, path, all, body) { Query = query };
    }

    public async Task<WsAnswer> HttpAsync(string method, string path, IReadOnlyDictionary<string, string> headers, string? body)
    {
        var split = path.IndexOf('?', StringComparison.Ordinal);
        var request = Head(method, split >= 0 ? path[..split] : path, split >= 0 ? path[(split + 1)..] : "", headers, Encoding.UTF8.GetBytes(body ?? ""));
        var response = await _host.SendAsync(request);
        return new WsAnswer(response.Status, Encoding.UTF8.GetString(response.Body.Span), response.NoSniff);
    }

    public async Task<WsAnswer> OpenAsync(string socket, string? origin, string query, string? bearer)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Upgrade"] = "websocket",
            ["Connection"] = "Upgrade",
            ["Sec-WebSocket-Version"] = "13",
            ["Sec-WebSocket-Key"] = "dGhlIHNhbXBsZSBub25jZQ==",
        };
        if (origin is not null)
            headers["Origin"] = origin;
        if (bearer is not null)
            headers["Authorization"] = $"Bearer {bearer}";
        var (response, opened) = await _host.OpenSocketAsync(Head("GET", "/ws", query, headers, []));
        if (opened is not null)
            _sockets[socket] = opened;
        return new WsAnswer(response.Status, Encoding.UTF8.GetString(response.Body.Span), response.NoSniff);
    }

    public async Task<WsAnswer> OpenCliAsync(string socket, string? origin, string? sessionId, string? token, IReadOnlyDictionary<string, string> headers)
    {
        var all = new Dictionary<string, string>(headers, StringComparer.OrdinalIgnoreCase)
        {
            ["Upgrade"] = "websocket",
            ["Connection"] = "Upgrade",
            ["Sec-WebSocket-Version"] = "13",
            ["Sec-WebSocket-Key"] = "dGhlIHNhbXBsZSBub25jZQ==",
        };
        if (origin is not null)
            all["Origin"] = origin;
        if (sessionId is not null)
            all[Dg.Daemon.Wire.CliWire.SessionIdHeader] = sessionId;
        if (token is not null)
            all[Dg.Daemon.Wire.CliWire.SessionTokenHeader] = token;
        var (response, opened) = await _host.OpenSocketAsync(Head("GET", Dg.Daemon.Wire.ChatFormat.CliPath, "", all, []));
        if (opened is not null)
            _sockets[socket] = opened;
        return new WsAnswer(response.Status, Encoding.UTF8.GetString(response.Body.Span), response.NoSniff);
    }

    public Task SendAsync(string socket, string text)
    {
        _sockets[socket].Receive(text);
        return Task.CompletedTask;
    }

    public async Task<string?> NextAsync(string socket, TimeSpan wait) => await _sockets[socket].NextAsync(wait);

    public async Task<(int Code, string Reason)?> ClosedAsync(string socket, TimeSpan wait)
    {
        var deadline = DateTime.UtcNow + wait;
        while (_sockets[socket].Closed is null && DateTime.UtcNow < deadline)
            await Task.Delay(20);
        return _sockets[socket].Closed;
    }

    public Task AdvanceAsync(int ms) => Task.Delay(ms + 50);

    public async Task SigtermAsync()
    {
        _run.Signals.Raise("SIGTERM");
        await Task.Delay(100);
    }

    public Task CloseAsync(string socket)
    {
        if (_sockets.Remove(socket, out var found))
            found.Disconnect();
        return Task.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _run.DisposeAsync();
        if (Directory.Exists(_root))
            Directory.Delete(_root, recursive: true);
    }
}
