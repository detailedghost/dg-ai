using Dg.Core.Paths;
using Dg.Phone.Files;
using Dg.Phone.Hook;
using Dg.Phone.Keys;
using Dg.Phone.Listener;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Files;
using Dg.Phone.Tests.Hook;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;
using Dg.Phone.Tests.Vault;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Listener;

internal sealed class MutableKeys : IKeySource
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, byte[]> _secrets = new(StringComparer.Ordinal);

    public HashSet<string> Failing { get; } = [];

    public bool Throws { get; set; }

    public int LoadAllCalls => Volatile.Read(ref _loadAllCalls);

    private int _loadAllCalls;

    public void SetIfAbsent(string id, byte[] secret)
    {
        lock (_gate)
            _secrets.TryAdd(id, secret);
    }

    public void Remove(string id)
    {
        lock (_gate)
            _secrets.Remove(id);
    }

    public void Set(string id, byte[] secret)
    {
        lock (_gate)
            _secrets[id] = secret;
    }

    public ValueTask<LoadedKey?> LoadAsync(string id, CancellationToken cancellationToken)
    {
        lock (_gate)
            return ValueTask.FromResult(
                _secrets.TryGetValue(id, out var secret)
                    ? new LoadedKey(secret, KeyStoreMode.Store)
                    : null
            );
    }

    public ValueTask<LoadedKeys> LoadAllAsync(CancellationToken cancellationToken)
    {
        Interlocked.Increment(ref _loadAllCalls);
        lock (_gate)
        {
            if (Throws)
                throw new IOException("store down");
            List<KeyEntry> keys = [];
            List<string> unreadable = [];
            foreach (var (id, secret) in _secrets.OrderBy(static pair => pair.Key, StringComparer.Ordinal))
            {
                if (Failing.Contains(id))
                    unreadable.Add(id);
                else
                    keys.Add(new KeyEntry(id, Convert.ToHexStringLower(Schnorr.GetPublicKey(secret)), secret));
            }
            return ValueTask.FromResult(new LoadedKeys(keys, unreadable));
        }
    }

    public ValueTask<LoadedKey?> LoadNumberKeyAsync(CancellationToken cancellationToken) =>
        LoadAsync("default", cancellationToken);
}

internal sealed class ListenerRig : IDisposable
{
    public const long Start = ManualTime.Start;
    public const string RelayUrl = "wss://relay.example";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-listener-").FullName;
    private readonly Lock _logGate = new();
    private readonly PhoneDbHarness _harness;
    private readonly bool _vaultSession;
    private CancellationTokenSource? _stop;
    private Task? _run;

    public ListenerRig(
        bool roster = false,
        bool hook = true,
        bool vaultKeys = true,
        bool vaultSession = false,
        Person? me = null,
        string relay = RelayUrl,
        bool seedPeer = true
    )
    {
        Paths = PidTestPaths.In(_root);
        _harness = new PhoneDbHarness(dir: Paths.PhoneRoot);
        Db = PhoneDb.OpenAt(_harness.DbPath, _harness.Dir, Time) is Opened opened
            ? opened.Db
            : throw new InvalidOperationException("db did not open");
        Me = me ?? Person.New();
        Peer = Person.New();
        PhoneDbHarness.SeedKey(Db, "default", Start);
        Db.SetJson("number", """{"secret":"number-secret-0001","as":"me"}""");
        Db.SetJson("number_key", "\"default\"");
        Db.SetJson("relays", $"[\"{relay}\"]");
        if (!roster)
            Db.SetJson("roster", "false");
        Keys.Set("default", Me.Secret);
        if (seedPeer)
        {
            PhoneStore.AddContact(
                Db,
                new ContactRecord(Peer.Npub, "alice", [relay], "default", Start, "accept", null, null, null)
            );
            PhoneStore.BumpAdmissionEpoch(Db);
        }
        if (vaultKeys)
        {
            foreach (var offset in (ReadOnlySpan<int>)[0, 1])
                Vault.Store[$"phone-vault/{KeyPeriods.Of(Start, offset)}"] = new string('7', 64);
        }
        _vaultSession = vaultSession;
        HookCommand = new FakeHookCommand();
        HookEnabled = hook;
        Fake.Receive = FakeReceiveMode.Ok;
    }

    public bool HookEnabled { get; }

    public DgPaths Paths { get; }

    public ManualTime Time { get; } = new();

    public PhoneDb Db { get; }

    public Person Me { get; }

    public Person Peer { get; }

    public MutableKeys Keys { get; } = new();

    public FakePool Pool { get; } = new();

    public FakeDiscovery Discovery { get; } = new();

    public IAgentDiscovery? DiscoveryOverride { get; set; }

    public Exception? EnsureKeyFailure { get; set; }

    public Func<Func<long, CancellationToken, ValueTask<long>>, CancellationToken, ValueTask>? RetireKeys { get; set; }

    public FakeVault Vault { get; } = new();

    public FakeWormhole Fake { get; } = new();

    public FakeHookCommand HookCommand { get; }

    public List<string> Logs { get; } = [];

    public Task? Running => _run;

    public int CountLogs(Func<string, bool> match)
    {
        lock (_logGate)
            return Logs.Count(match);
    }

    public string LogText()
    {
        lock (_logGate)
            return string.Join('\n', Logs);
    }

    public bool Logged(Func<string, bool> match)
    {
        lock (_logGate)
            return Logs.Any(match);
    }

    public LockSeams? Seams { get; set; }

    public ListenerOptions Options(int pid = 4242) =>
        new()
        {
            Paths = Paths,
            Db = Db,
            Keys = Keys,
            Time = Time,
            Pid = pid,
            Version = "9.9.9",
            CreatePool = () => Pool,
            Hook = HookEnabled ? new HookTarget(["hook"], 2000) : null,
            HookCommand = HookCommand,
            VaultGrant = Vault,
            VaultSession = _vaultSession ? Vault : null,
            Wormhole = Fake.Options(),
            Liveness = new LivenessOptions { Random = () => 0 },
            Presence = new PresenceGap { Random = () => 0 },
            Log = WriteLog,
            Discovery = DiscoveryOverride ?? Discovery,
            EnsureKey = (id, _) =>
            {
                if (EnsureKeyFailure is not null)
                    throw EnsureKeyFailure;
                Keys.SetIfAbsent(id, Person.New().Secret);
                return ValueTask.CompletedTask;
            },
            RetireKeys = RetireKeys,
            LockSeams = Seams,
        };

    private void WriteLog(string line)
    {
        lock (_logGate)
            Logs.Add(line);
    }

    public void Start_(int pid = 4242)
    {
        _stop = new CancellationTokenSource();
        _run = new ListenerRunner(Options(pid)).RunAsync(_stop.Token);
    }

    public async Task StopAsync()
    {
        if (_stop is null || _run is null)
            return;
        await _stop.CancelAsync();
        await _run.WaitAsync(TimeSpan.FromSeconds(20));
    }

    public long Count(string sql) => (long)TableDump.Rows(Db, sql)[0]["n"]!;

    public List<string> Notices() =>
        [
            .. TableDump
                .Rows(Db, "SELECT text FROM messages WHERE sender = 'phone' ORDER BY ts, id")
                .Select(static row => (string)row["text"]!),
        ];

    public NostrEvent FromPeer(string text, long at, params string[][] tags) =>
        Wraps.Chat(Peer, Me.Pub, text, at, tags);

    public async Task WaitUntilAsync(Func<bool> condition, int tries = 600)
    {
        for (var i = 0; i < tries && !condition(); i++)
            await Task.Delay(10);
        Assert.True(condition());
    }

    public void Dispose()
    {
        _stop?.Cancel();
        try
        {
            _run?.Wait(TimeSpan.FromSeconds(5));
        }
        catch (AggregateException) { }
        _stop?.Dispose();
        Db.Dispose();
        _harness.Dispose();
        Directory.Delete(_root, recursive: true);
    }
}
