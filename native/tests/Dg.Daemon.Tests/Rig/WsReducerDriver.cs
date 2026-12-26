using System.Net;
using System.Text;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Daemon.Config;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal sealed class WsReducerDriver : IWsDriver
{
    public const int Port = 4100;
    public const string OwnerValue = "owner-token-for-the-ws-replay-0001";

    private readonly StoreHome _home;
    private readonly StoreRig _store;
    private readonly CredentialsOpened _credentials;
    private readonly ManualTimeProvider _clock;
    private readonly ReducerHarness _harness;
    private readonly long _seed;
    private readonly Dictionary<string, long> _ids = new(StringComparer.Ordinal);
    private readonly Dictionary<long, Queue<string>> _frames = [];
    private readonly Dictionary<long, (int Code, string Reason)> _closed = [];
    private readonly Dictionary<string, DateTimeOffset> _timers = new(StringComparer.Ordinal);
    private readonly string _root = Directory.CreateTempSubdirectory("dg-ws-replay-").FullName;
    private long _requestId;
    private long _socketId;
    private long _blocks;
    private int _seen;
    private int _postedSeen;

    public WsReducerDriver(JsonNode scenario)
    {
        _seed = scenario["randomSeed"]!.GetValue<long>();
        _clock = new ManualTimeProvider(DateTimeOffset.Parse(scenario["clockStart"]!.GetValue<string>(), System.Globalization.CultureInfo.InvariantCulture));
        Binding = new WsBinding(Port, OwnerValue, _root, "daemon-1");
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["DG_IDLE_TTL_MS"] = "600000" };
        foreach (var (key, value) in scenario["env"]?.AsObject() ?? new JsonObject())
            env[key] = Binding.Text(value!.GetValue<string>());
        _home = new StoreHome(home =>
        {
            foreach (var (key, value) in env)
            {
                if (key.StartsWith("DG_", StringComparison.Ordinal))
                    home[key] = value;
            }
        });
        ConfigPath = _home.Paths.DaemonConfigPath;
        if (scenario["config"] is { } config)
        {
            Directory.CreateDirectory(Path.GetDirectoryName(ConfigPath)!);
            File.WriteAllText(ConfigPath, Binding.Resolve(config)!.ToJsonString());
        }
        _store = StoreRig.Open(_home, time: _clock);
        _credentials = CredentialsRig.OpenAgainst(_home, _store.Opened.Meta, new StoreSeams(_home.Env) { Time = _clock });
        var start = TestStates.Start(Port) with { Sessions = SessionsState.Empty with { Config = SessionConfig.FromEnv(env) } };
        _harness = new ReducerHarness(start, interpreters: [_store.Interpreter, _credentials.Interpreter, new FileEffects(ConfigPath), new ExecutableLookupInterpreter(env.GetValueOrDefault("PATH"))]);
        Send(new Started());
    }

    public WsBinding Binding { get; }

    public string ConfigPath { get; }

    public ReducerHarness Harness => _harness;

    private void Send(IDaemonMessage message)
    {
        _harness.Facts = new MessageFacts(_clock.GetUtcNow())
        {
            OwnerToken = new Secret(OwnerValue),
            PinnedOrigin = OriginPin.Get(ConfigPath),
            PwPhiSites = static () => new PhiSitesRead([], false),
            Random = SessionRig.BlockFor(_seed + ++_blocks),
        };
        _harness.Send(message);
        Drain();
        while (_postedSeen < _harness.Posted.Count)
        {
            _harness.Send(_harness.Posted[_postedSeen++]);
            Drain();
        }
    }

    private void Drain()
    {
        for (; _seen < _harness.Effects.Count; _seen++)
        {
            switch (_harness.Effects[_seen])
            {
                case SendFrame send:
                    Queue(send.SocketId).Enqueue(Encoding.UTF8.GetString(send.Payload.Span));
                    break;
                case CloseSocket close:
                    _closed[close.SocketId] = (close.Code, close.Reason);
                    break;
                case StartTimer start:
                    _timers[start.Key] = _clock.GetUtcNow() + start.Due;
                    break;
                case CancelTimer cancel:
                    _timers.Remove(cancel.Key);
                    break;
            }
        }
    }

    private Queue<string> Queue(long id)
    {
        if (!_frames.TryGetValue(id, out var queue))
            _frames[id] = queue = new Queue<string>();
        return queue;
    }

    private (long Id, DaemonResponse? Answer) Request(string method, string path, string query, IReadOnlyDictionary<string, string> headers, string? body)
    {
        var id = ++_requestId;
        var all = new Dictionary<string, string>(headers, StringComparer.OrdinalIgnoreCase);
        all.TryAdd("Host", $"127.0.0.1:{Port}");
        var head = new DaemonRequest(method, path, all, ReadOnlyMemory<byte>.Empty) { Query = query };
        Send(new HttpRequestReceived(id, head));
        if (_harness.Effects.OfType<ReadBody>().Any(read => read.RequestId == id) && AnswerOf(id) is null)
            Send(HttpBodyRead.Bytes(id, Encoding.UTF8.GetBytes(body ?? "")));
        return (id, AnswerOf(id));
    }

    private DaemonResponse? AnswerOf(long id) =>
        _harness.Effects.OfType<Respond>().LastOrDefault(respond => respond.RequestId == id)?.Response;

    private static WsAnswer Describe(DaemonResponse response) =>
        new(response.Status, Encoding.UTF8.GetString(response.Body.Span), response.NoSniff);

    public Task<WsAnswer> HttpAsync(string method, string path, IReadOnlyDictionary<string, string> headers, string? body)
    {
        var split = path.IndexOf('?', StringComparison.Ordinal);
        var query = split >= 0 ? path[(split + 1)..] : "";
        var (_, answer) = Request(method, split >= 0 ? path[..split] : path, query, headers, body);
        return Task.FromResult(Describe(answer ?? throw new InvalidOperationException($"no answer to {method} {path}")));
    }

    public Task<WsAnswer> OpenAsync(string socket, string? origin, string query, string? bearer)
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
        var (_, answer) = Request("GET", "/ws", query, headers, null);
        var response = answer ?? throw new InvalidOperationException("no answer to the upgrade");
        if (response.UpgradeToWebSocket)
        {
            var id = ++_socketId;
            _ids[socket] = id;
            Send(new SocketOpened(id, SocketKind.Ws, origin, Origin.IsLocalPageOrigin(origin, Port)));
        }
        return Task.FromResult(Describe(response));
    }

    public Task<WsAnswer> OpenCliAsync(string socket, string? origin, string? sessionId, string? token, IReadOnlyDictionary<string, string> headers)
    {
        var all = new Dictionary<string, string>(headers, StringComparer.OrdinalIgnoreCase)
        {
            ["Host"] = $"127.0.0.1:{Port}",
            ["Upgrade"] = "websocket",
            ["Connection"] = "Upgrade",
            ["Sec-WebSocket-Version"] = "13",
            ["Sec-WebSocket-Key"] = "dGhlIHNhbXBsZSBub25jZQ==",
        };
        if (origin is not null)
            all["Origin"] = origin;
        if (sessionId is not null)
            all[Dg.Daemon.Wire.CliWire.SessionIdHeader] = sessionId;
        var id = ++_requestId;
        var head = new DaemonRequest("GET", Dg.Daemon.Wire.ChatFormat.CliPath, all, ReadOnlyMemory<byte>.Empty) { SessionToken = token is null ? null : new Secret(token) };
        Send(new HttpRequestReceived(id, head));
        var response = AnswerOf(id) ?? throw new InvalidOperationException("no answer to the /cli upgrade");
        if (response.UpgradeToWebSocket)
        {
            var opened = ++_socketId;
            _ids[socket] = opened;
            Send(new SocketOpened(opened, SocketKind.Cli, origin, false) { Capability = sessionId is not null && token is not null ? new Capability(sessionId, new Secret(token)) : null });
        }
        return Task.FromResult(Describe(response));
    }

    public Task SendAsync(string socket, string text)
    {
        Send(new SocketFrameReceived(_ids[socket], Encoding.UTF8.GetBytes(text)));
        return Task.CompletedTask;
    }

    public Task<string?> NextAsync(string socket, TimeSpan wait) =>
        Task.FromResult(_ids.TryGetValue(socket, out var id) && Queue(id).TryDequeue(out var frame) ? frame : null);

    public Task<(int Code, string Reason)?> ClosedAsync(string socket, TimeSpan wait) =>
        Task.FromResult(_closed.TryGetValue(_ids[socket], out var closed) ? ((int, string)?)closed : null);

    public Task AdvanceAsync(int ms)
    {
        var target = _clock.GetUtcNow() + TimeSpan.FromMilliseconds(ms);
        while (_timers.Where(pair => pair.Value <= target).OrderBy(pair => pair.Value).FirstOrDefault() is { Key: { } key } due)
        {
            _timers.Remove(key);
            if (due.Value > _clock.GetUtcNow())
                _clock.Advance(due.Value - _clock.GetUtcNow());
            Send(new TimerFired(key));
        }
        _clock.Advance(target - _clock.GetUtcNow());
        return Task.CompletedTask;
    }

    public Task SigtermAsync()
    {
        Send(new ShutdownRequested("SIGTERM"));
        var completed = new HashSet<long>();
        for (var step = 0; step < 32 && _harness.State.Shutdown.Stage is { } stage && stage != ShutdownStage.Exit; step++)
        {
            foreach (var key in _harness.Effects.OfType<SendFrame>().Select(send => send.CompletionKey).OfType<long>().Where(completed.Add).ToList())
                Send(new SendCompleted(key));
            if (_harness.State.Shutdown.Stage is { } current && current != ShutdownStage.Exit)
                Send(new ShutdownStageDone(current));
        }
        return Task.CompletedTask;
    }

    public Task CloseAsync(string socket)
    {
        if (_ids.Remove(socket, out var id))
            Send(new SocketClosed(id));
        return Task.CompletedTask;
    }

    public ValueTask DisposeAsync()
    {
        _credentials.Interpreter.Dispose();
        _store.Dispose();
        _home.Dispose();
        if (Directory.Exists(_root))
            Directory.Delete(_root, recursive: true);
        return ValueTask.CompletedTask;
    }

    private sealed class FileEffects(string configPath) : IEffectInterpreter
    {
        public bool Handles(IDaemonEffect effect) => effect is ResolveCwd or PinOrigin or PinOriginForUpgrade or RemoveSessionToken;

        public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
        {
            switch (effect)
            {
                case ResolveCwd resolve:
                    return new CwdResolved(resolve.RequestId, Directory.Exists(resolve.Cwd) ? WsBinding.RealPath(resolve.Cwd) : null);
                case PinOriginForUpgrade upgrade:
                    OriginPin.PinIfUnset(configPath, upgrade.Origin);
                    return new UpgradePinned(upgrade.RequestId, upgrade.CanUpgrade);
                case PinOrigin pin:
                    OriginPin.PinIfUnset(configPath, pin.Origin);
                    return null;
                default:
                    return null;
            }
        }
    }
}
