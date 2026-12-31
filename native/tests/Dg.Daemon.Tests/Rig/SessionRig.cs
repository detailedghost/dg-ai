using System.Buffers.Text;
using System.Text;
using System.Text.Json;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Rig;

internal sealed class SessionRig : ITurnPorts
{
    public const string OwnerValue = "owner-token-for-the-rig-0001";
    public const string Cwd = "/work/repo";

    private readonly TurnEngine _engine;
    private readonly List<IDaemonEffect> _effects = [];
    private readonly List<IDaemonMessage> _messages = [];
    private readonly List<MessageFacts> _facts = [];
    private readonly List<string> _log = [];
    private readonly Queue<IDaemonMessage> _posted = new();
    private readonly QueuePoster _poster;
    private long _seed;
    private long _requestId;

    public SessionRig(Func<DaemonState, DaemonState>? configure = null, int port = 4100)
    {
        Port = port;
        _poster = new QueuePoster(_posted);
        var start = TestStates.Start(port);
        _engine = new TurnEngine(configure?.Invoke(start) ?? start, Reduce, this);
    }

    private Func<DaemonState, DaemonState>? _patch;

    /// <summary>Changes the state before the next message, as a Bun spec that writes the registry record in place.</summary>
    public void Patch(Func<DaemonState, DaemonState> change) => _patch = change;

    private ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts)
    {
        if (_patch is { } patch)
        {
            _patch = null;
            state = patch(state);
        }
        return RootReducer.Reduce(state, message, facts);
    }

    public int Port { get; }

    public string Loopback => TestStates.Loopback(Port);

    public string LocalOrigin => $"http://{Loopback}";

    public DateTimeOffset Now { get; set; } = TestStates.Epoch;

    public string? PinnedOrigin { get; set; }

    public JsValue? JobsConfig { get; set; }

    public bool JobsConfigUnreadable { get; set; }

    public PhiSitesRead? PwPhi { get; set; } = new PhiSitesRead([], false);

    public Secret OwnerToken { get; set; } = new(OwnerValue);

    public Func<string, string?> Resolve { get; set; } = static cwd => cwd;

    public Func<IStoreEffect, bool> FailStore { get; set; } = static _ => false;

    public RandomBlock? Fixed { get; set; }

    public long WalPages { get; set; }

    public IEffectInterpreter? Store { get; set; }

    public Func<IDaemonEffect, bool> Fail { get; set; } = static _ => false;

    public ArchivePruneCounts ArchivePruned { get; set; } = new(0, 0);

    public long MessagesPruned { get; set; }

    public long AgentMessagesPruned { get; set; }

    public DaemonState State => _engine.State;

    public IReadOnlyList<IDaemonEffect> Effects => _effects;

    public IReadOnlyList<IDaemonMessage> Messages => _messages;

    public IReadOnlyList<MessageFacts> Facts => _facts;

    public IReadOnlyList<string> Log => _log;

    public IEnumerable<string> LogLines => _effects.OfType<WriteLog>().Select(line => line.Text);

    public IEnumerable<T> EffectsOf<T>()
        where T : IDaemonEffect => _effects.OfType<T>();

    public void Clear() => _effects.Clear();

    public void Shutdown()
    {
        Send(new ShutdownRequested("SIGTERM"));
        for (var step = 0; step < 16 && State.Shutdown.Stage is { } stage && stage != ShutdownStage.Exit; step++)
            Send(new ShutdownStageDone(stage));
    }

    public bool PumpPosted { get; set; }

    public List<IEffectInterpreter> Interpreters { get; } = [];

    public void Send(IDaemonMessage message)
    {
        _engine.Run(message);
        while (PumpPosted && _posted.TryDequeue(out var next))
            _engine.Run(next);
    }

    public MessageFacts FactsOf(IDaemonMessage message) => _facts[_messages.FindIndex(seen => ReferenceEquals(seen, message))];

    public DaemonResponse? AnswerTo(long requestId) =>
        _effects.OfType<Respond>().LastOrDefault(respond => respond.RequestId == requestId)?.Response;

    public DaemonResponse Request(
        string method,
        string path,
        string? body = null,
        IReadOnlyDictionary<string, string>? headers = null,
        bool owner = false,
        string? host = null
    )
    {
        var id = BeginRequest(method, path, body, headers, owner, host);
        return AnswerTo(id) ?? throw new InvalidOperationException($"no answer to {method} {path}");
    }

    public long BeginRequest(
        string method,
        string path,
        string? body = null,
        IReadOnlyDictionary<string, string>? headers = null,
        bool owner = false,
        string? host = null
    )
    {
        var id = ++_requestId;
        var all = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["Host"] = host ?? Loopback };
        if (owner)
            all["X-Dg-Owner-Token"] = OwnerValue;
        if (headers is not null)
        {
            foreach (var (name, value) in headers)
                all[name] = value;
        }
        var query = "";
        var split = path.IndexOf('?', StringComparison.Ordinal);
        if (split >= 0)
        {
            query = path[(split + 1)..];
            path = path[..split];
        }
        var head = new DaemonRequest(method, path, all, ReadOnlyMemory<byte>.Empty) { Query = query };
        Send(new HttpRequestReceived(id, head));
        if (_effects.OfType<ReadBody>().LastOrDefault(read => read.RequestId == id) is not null && AnswerTo(id) is null)
            Send(HttpBodyRead.Bytes(id, Encoding.UTF8.GetBytes(body ?? "")));
        return id;
    }

    public DaemonResponse Post(string path, string body, bool owner = true, IReadOnlyDictionary<string, string>? headers = null) =>
        Request("POST", path, body, headers is null ? JsonHeaders : Merge(JsonHeaders, headers), owner);

    public DaemonResponse Get(string path, bool owner = true, IReadOnlyDictionary<string, string>? headers = null) =>
        Request("GET", path, null, headers, owner);

    public JsonElement Json(string path, string body, bool owner = true) =>
        Parse(Post(path, body, owner));

    public SessionRecord StartSession(string cwd = Cwd, string role = "agent", string identity = "claude")
    {
        var answer = Post("/start", $$"""{"cwd":"{{JsonEncodedText.Encode(cwd)}}","role":"{{role}}","agentIdentity":"{{identity}}"}""");
        Assert.Equal(200, answer.Status);
        var id = Parse(answer).GetProperty("sessionId").GetString()!;
        return State.Sessions.Get(id)!;
    }

    public static JsonElement Parse(DaemonResponse response) => JsonDocument.Parse(response.Body).RootElement.Clone();

    public static string Text(DaemonResponse response) => Encoding.UTF8.GetString(response.Body.Span);

    public static string TokenOf(RandomBlock block) => Base64Url.EncodeToString(block.TokenBytes.Span);

    public static bool IsUuid(string text) =>
        text.Length == 36
        && text[8] == '-'
        && text[13] == '-'
        && text[18] == '-'
        && text[23] == '-'
        && text[14] == '4'
        && "89ab".Contains(text[19], StringComparison.Ordinal)
        && text.Where(c => c != '-').All(Uri.IsHexDigit)
        && text == text.ToLowerInvariant();

    public static IReadOnlyDictionary<string, string> JsonHeaders { get; } =
        new Dictionary<string, string> { ["Content-Type"] = "application/json" };

    public static IReadOnlyDictionary<string, string> Merge(IReadOnlyDictionary<string, string> left, IReadOnlyDictionary<string, string> right)
    {
        var merged = new Dictionary<string, string>(left, StringComparer.OrdinalIgnoreCase);
        foreach (var (name, value) in right)
            merged[name] = value;
        return merged;
    }

    public static RandomBlock BlockWithDraws(double draw) =>
        BlockFor(1) with { NameDraws = [.. Enumerable.Repeat(draw, 40)] };

    public static RandomBlock BlockFor(long seed)
    {
        var id = new byte[16];
        var token = new byte[32];
        var code = new byte[24];
        for (var i = 0; i < id.Length; i++)
            id[i] = Mixed(seed, i, 7);
        for (var i = 0; i < token.Length; i++)
            token[i] = Mixed(seed, i, 13);
        for (var i = 0; i < code.Length; i++)
            code[i] = Mixed(seed, i, 11);
        var draws = new double[40];
        for (var i = 0; i < draws.Length; i++)
            draws[i] = ((seed * 0.013) + (i * 0.021)) % 1.0;
        return new RandomBlock(id, token, code, draws);
    }

    private static byte Mixed(long seed, int index, int salt)
    {
        var x = ((ulong)seed * 0x9E3779B97F4A7C15UL) ^ ((ulong)(index + 1) * 0xBF58476D1CE4E5B9UL) ^ (ulong)salt;
        x ^= x >> 31;
        x *= 0x94D049BB133111EBUL;
        x ^= x >> 29;
        return (byte)x;
    }

    MessageFacts ITurnPorts.FactsFor(IDaemonMessage message)
    {
        var facts = new MessageFacts(Now) { OwnerToken = OwnerToken, PinnedOrigin = PinnedOrigin, JobsConfig = JobsConfig, JobsConfigUnreadable = JobsConfigUnreadable, PwPhiSites = PwPhi, Random = Fixed ?? BlockFor(++_seed) };
        _messages.Add(message);
        _facts.Add(facts);
        return facts;
    }

    void ITurnPorts.Observe(IDaemonEffect effect) => _effects.Add(effect);

    IDaemonMessage? ITurnPorts.Execute(IDaemonEffect effect) =>
        effect switch
        {
            _ when Fail(effect) => throw new InvalidOperationException("effect failed"),
            IStoreEffect store when FailStore(store) => throw new InvalidOperationException("disk is full"),
            _ when Store is { } store && store.Handles(effect) => store.Run(effect, _poster),
            _ when Interpreters.Find(found => found.Handles(effect)) is { } found => found.Run(effect, _poster),
            PinOriginForUpgrade pin => new UpgradePinned(pin.RequestId, pin.CanUpgrade),
            ResolveCwd resolve => new CwdResolved(resolve.RequestId, Resolve(resolve.Cwd)),
            VerifyGrant verify => new GrantVerified(false) { Ticket = verify.Ticket },
            IStoreEffect store when FailStore(store) => throw new InvalidOperationException("disk is full"),
            WalPageCount wal => new CountResult(wal, WalPages),
            MaintainArchive => new ArchivePruned(ArchivePruned),
            PruneMessages prune => new CountResult(prune, MessagesPruned),
            PruneAgentMessages prune => new CountResult(prune, AgentMessagesPruned),
            LoadSessions => new SessionsLoaded([]),
            ReadJobSummaries read => new JobSummariesRead(read, []),
            ReadSubagentNames read => new SubagentNamesRead(read, null),
            IStoreEffect store => new StoreAcked(store),
            _ => null,
        };

    void ITurnPorts.Log(DaemonLogLevel level, string text) => _log.Add($"{level}: {text}");

    private sealed class QueuePoster(Queue<IDaemonMessage> sink) : IMessagePoster
    {
        public void Post(IDaemonMessage message) => sink.Enqueue(message);
    }
}
