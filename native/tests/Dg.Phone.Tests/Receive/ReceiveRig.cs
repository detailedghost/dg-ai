using Dg.Phone.Keys;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

internal sealed class ReceiveRig : IDisposable
{
    public const long Start = PhoneDbHarness.Start;
    public const string NumberSecret = "number-secret-0001";
    public const string RelayUrl = "wss://relay.example";

    private readonly PhoneDbHarness _harness = new();

    public ReceiveRig(
        bool presenceOn = true,
        bool withNumber = true,
        bool rosters = false,
        Person? me = null,
        string relay = RelayUrl
    )
    {
        Relay = relay;
        Db = _harness.Open();
        Me = me ?? Person.New();
        MeKey = Me.Key();
        Keys = [MeKey];
        PhoneDbHarness.SeedKey(Db, MeKey.Id, Start);
        if (withNumber)
        {
            Db.SetJson("number", $$"""{"secret":"{{NumberSecret}}","as":"me"}""");
            Db.SetJson("number_key", "\"default\"");
        }
        Db.SetJson("relays", $"[\"{relay}\"]");
        if (!presenceOn)
            Db.SetJson("presence", "false");
        Presence = new Presence(
            new PresenceOptions
            {
                Db = Db,
                Pool = Pool,
                Time = Time,
                Keys = () => Keys,
                ConfirmMs = 0,
                OnOnline = online => Online.Add(online),
            }
        );
        KeySource.Set("default", Me.Secret);
        if (rosters)
            Rosters = new RosterService(
                new RosterOptions
                {
                    Db = Db,
                    Time = Time,
                    Keys = KeySource,
                    CreatePool = () => Pool,
                    Discovery = Discovery,
                    EnsureKey = (id, _) =>
                    {
                        KeySource.Ensure(id);
                        return ValueTask.CompletedTask;
                    },
                    Debug = Debugged.Add,
                    WriteErr = Failures.Add,
                }
            );
        Pipeline = new InboxPipeline(
            new InboxOptions
            {
                Db = Db,
                Time = Time,
                Presence = Presence,
                Rosters = Rosters,
                Log = Logs.Add,
                OnMail = () => Mail++,
            }
        );
    }

    public FakeKeys KeySource { get; } = new();

    public FakeDiscovery Discovery { get; } = new();

    public RosterService? Rosters { get; }

    public List<string> Debugged { get; } = [];

    public List<string> Failures { get; } = [];

    public string Relay { get; }

    public PhoneDb Db { get; }

    public MutableTime Time => _harness.Time;

    public Person Me { get; }

    public KeyEntry MeKey { get; }

    public IReadOnlyList<KeyEntry> Keys { get; }

    public FakePool Pool { get; } = new();

    public Presence Presence { get; }

    public InboxPipeline Pipeline { get; }

    public List<string> Logs { get; } = [];

    public List<string> Online { get; } = [];

    public int Mail { get; private set; }

    public long Now => Time.Seconds;

    public Person Befriend(string handle, string keyId = "default", string via = "accept")
    {
        var person = Person.New();
        PhoneStore.AddContact(
            Db,
            new ContactRecord(person.Npub, handle, [Relay], keyId, Now, via, null, null, null)
        );
        PhoneStore.BumpAdmissionEpoch(Db);
        return person;
    }

    public void AddInvite(
        string secret,
        long expiresAt,
        string name = "dg",
        string? relays = null
    ) =>
        PhoneDbHarness.Seed(
            Db,
            "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ($s, $at, $as, NULL, 'default', $relays)",
            ("$s", secret),
            ("$at", expiresAt),
            ("$as", name),
            ("$relays", relays ?? "[]")
        );

    public LiveVerdict Live(NostrEvent wrap) => Pipeline.AdmitLive(wrap, Keys, Now);

    public IReadOnlyList<string> CatchUp(params NostrEvent[] wraps) => CatchUpAt(Now, wraps);

    public IReadOnlyList<string> CatchUpAt(long startedAt, params NostrEvent[] wraps)
    {
        var session = Pipeline.BeginCatchUp();
        List<OpenedWrap> opened = [];
        foreach (var wrap in wraps)
        {
            var result = Nip59.Unwrap(wrap, Keys);
            if (result.Rumor is { } rumor && result.Key is { } key)
                opened.Add(new OpenedWrap(wrap, rumor, key));
        }
        return session.Apply([.. opened.OrderBy(item => item.Rumor.CreatedAt)], Keys, startedAt).Remembered;
    }

    public List<Dictionary<string, object?>> Rows(string table, string orderBy = "rowid") =>
        TableDump.Rows(Db, $"SELECT * FROM {table} ORDER BY {orderBy}");

    public List<string> Texts() =>
        [
            .. Rows("messages", "ts, id")
                .Where(row => (string)row["sender"]! != "phone")
                .Select(row => (string)row["text"]!),
        ];

    public List<string> Notices() =>
        [
            .. Rows("messages", "ts, id")
                .Where(row => (string)row["sender"]! == "phone")
                .Select(row => (string)row["text"]!),
        ];

    public OpenedWrap Open(NostrEvent wrap)
    {
        var result = Nip59.Unwrap(wrap, Keys);
        return new OpenedWrap(wrap, result.Rumor!, result.Key!);
    }

    public List<(NostrEvent Wrap, NostrEvent Rumor)> Opened(Person to, int kind)
    {
        List<(NostrEvent, NostrEvent)> found = [];
        foreach (var wrap in Pool.Events)
        {
            if (!wrap.Tags.Any(tag => tag.Count > 1 && tag[0] == "p" && tag[1] == to.Pub))
                continue;
            var result = Nip59.Unwrap(wrap, [to.Key()]);
            if (result.Rumor is { } rumor && rumor.Kind == kind)
                found.Add((wrap, rumor));
        }
        return found;
    }

    public long? DeliveredAt(string id)
    {
        var row = Rows("messages").SingleOrDefault(r => (string)r["id"]! == id);
        return row?["delivered_at"] as long?;
    }

    public async Task SettleAsync()
    {
        await Presence.SettleAsync();
        await Pipeline.SettleAsync();
    }

    public void Dispose()
    {
        Pipeline.SettleAsync().AsTask().GetAwaiter().GetResult();
        Presence.Stop();
        Presence.SettleAsync().AsTask().GetAwaiter().GetResult();
        Pipeline.SettleAsync().AsTask().GetAwaiter().GetResult();
        Db.Dispose();
        _harness.Dispose();
    }
}

internal sealed class FakeKeys : IKeySource
{
    private readonly Dictionary<string, byte[]> _secrets = new(StringComparer.Ordinal);

    public void Set(string id, byte[] secret) => _secrets[id] = secret;

    public Person Ensure(string id)
    {
        if (_secrets.TryGetValue(id, out var existing))
            return Person.Of(existing);
        var person = Person.New();
        _secrets[id] = person.Secret;
        return person;
    }

    public int Loads { get; private set; }

    public ValueTask<LoadedKey?> LoadAsync(string id, CancellationToken cancellationToken)
    {
        Loads++;
        return ValueTask.FromResult(
            _secrets.TryGetValue(id, out var secret)
                ? new LoadedKey(secret, KeyStoreMode.File)
                : null
        );
    }

    public ValueTask<LoadedKeys> LoadAllAsync(CancellationToken cancellationToken) =>
        ValueTask.FromResult(new LoadedKeys([], []));

    public ValueTask<LoadedKey?> LoadNumberKeyAsync(CancellationToken cancellationToken) =>
        LoadAsync("default", cancellationToken);
}

internal sealed class FakeDiscovery : IAgentDiscovery
{
    public List<DiscoveredAgent> Found { get; } = [];

    public int Calls { get; private set; }

    public IReadOnlyList<DiscoveredAgent> Discover()
    {
        Calls++;
        return Found;
    }
}
