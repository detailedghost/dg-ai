using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Keys;
using Dg.Phone.Listener;
using Dg.Phone.Nostr;
using Dg.Phone.Store;
using Dg.Phone.Tests.Files;
using Dg.Phone.Tests.Keys;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Listener;

public sealed class FileKeyListenerTests : IDisposable
{
    private const int QuietPolls = 8;

    private readonly MemoryCredentials _credentials = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly List<ListenerRig> _rigs = [];
    private Task? _run;

    public static TheoryData<string> Scenarios
    {
        get
        {
            TheoryData<string> names = [];
            foreach (var name in PhoneFixtures.RowNames(ReceiveScenarios.File, "scenarios"))
            {
                if (PhoneFixtures.Row(ReceiveScenarios.File, "scenarios", name).GetProperty("setup").GetProperty("roster").ValueKind == JsonValueKind.Null)
                    names.Add(name);
            }
            return names;
        }
    }

    public void Dispose()
    {
        _stop.Cancel();
        try
        {
            _run?.Wait(TimeSpan.FromSeconds(10));
        }
        catch (AggregateException) { }
        _stop.Dispose();
        foreach (var rig in _rigs)
            rig.Dispose();
    }

    private ListenerRig NewRig(Person? me = null, string relay = ListenerRig.RelayUrl, bool seedPeer = true)
    {
        var rig = new ListenerRig(hook: false, vaultKeys: false, me: me, relay: relay, seedPeer: seedPeer);
        _rigs.Add(rig);
        return rig;
    }

    private static void ToFile(ListenerRig rig, string id, byte[] secret) =>
        PhoneDbHarness.Seed(
            rig.Db,
            "UPDATE keys SET nsec = $nsec, in_store = 0 WHERE id = $id",
            ("$nsec", Nip19.EncodeNsec(secret)),
            ("$id", id)
        );

    private static void ToStore(ListenerRig rig, string id) =>
        PhoneDbHarness.Seed(rig.Db, "UPDATE keys SET nsec = NULL, in_store = 1 WHERE id = $id", ("$id", id));

    private CountingKeys Start(ListenerRig rig)
    {
        var keys = new CountingKeys(new KeyStore(rig.Db, _credentials));
        _run = new ListenerRunner(rig.Options() with { Keys = keys, EnsureKey = static (_, _) => ValueTask.CompletedTask }).RunAsync(_stop.Token);
        return keys;
    }

    private static async Task TickAsync(ListenerRig rig, CountingKeys keys, TimeSpan? gap = null)
    {
        var before = keys.LoadAllCalls;
        rig.Time.Advance(gap ?? ListenerOptions.KeyWatchInterval);
        await rig.WaitUntilAsync(() => keys.LoadAllCalls > before);
        await Task.Delay(200, TestContext.Current.CancellationToken);
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Listener_FileKeys_WritesTheSameRowsAndLogsAsTheBunListener(string name)
    {
        var scenario = PhoneFixtures.Row(ReceiveScenarios.File, "scenarios", name);
        var me = Person.Of(scenario.Bytes("me"));
        var parties = ReceiveScenarios.Parties(scenario);
        var setup = scenario.GetProperty("setup");
        var rig = NewRig(me, scenario.Text("relay"), seedPeer: false);
        ReceiveScenarios.Seed(rig.Db, scenario.Text("relay"), ListenerRig.Start, me, setup, parties["alice"].Person);
        ToFile(rig, "default", me.Secret);
        foreach (var key in setup.GetProperty("keys").EnumerateArray())
            ToFile(rig, key.GetString()!, Person.New().Secret);
        if (setup.GetProperty("files").GetBoolean())
            rig.Fake.Receive = FakeReceiveMode.Hang;
        var wraps = ReceiveScenarios.Wraps(scenario);
        var catchUp = scenario.Text("mode") == "catchUp";
        if (catchUp)
            rig.Pool.Events.AddRange(wraps);

        Start(rig);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        if (!catchUp)
        {
            foreach (var wrap in wraps)
            {
                rig.Pool.DeliverUnfiltered(wrap);
                await QuietAsync(rig, 3);
            }
        }
        await QuietAsync(rig, QuietPolls);
        await _stop.CancelAsync();
        await _run!.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);

        var expected = scenario.GetProperty("expected");
        ReceiveScenarios.AssertSame(
            ReceiveScenarios.ExpectedTables(expected, settings: true).ToJsonString(),
            ReceiveScenarios.ActualTables(rig.Db, settings: true).ToJsonString()
        );
        Assert.Equal(
            string.Join('\n', expected.GetProperty("logs").EnumerateArray().Select(static line => line.GetString()!)),
            string.Join('\n', ReceiveScenarios.Logged(rig.Logs))
        );
    }

    [Fact]
    public async Task Listener_KeyMovesToTheStoreWithTheSameSecret_UsesTheStoreKeyAndDoesNotResubscribe()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var keys = Start(rig);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        var queried = rig.Pool.Queried.Count;
        Assert.Equal(0, _credentials.Reads);
        _credentials.Set(KeyStore.CredentialName("default"), Nip19.EncodeNsec(rig.Me.Secret));
        ToStore(rig, "default");

        await TickAsync(rig, keys);

        Assert.True(_credentials.Reads > 0);
        Assert.Equal(queried, rig.Pool.Queried.Count);
        Assert.DoesNotContain(rig.Notices(), static text => text.Contains("key changed", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Listener_KeyMovesToTheStoreWithAnotherSecret_ResubscribesAndNotesTheChange()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var keys = Start(rig);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        var queried = rig.Pool.Queried.Count;
        var other = Person.New();
        _credentials.Set(KeyStore.CredentialName("default"), Nip19.EncodeNsec(other.Secret));
        ToStore(rig, "default");

        await TickAsync(rig, keys);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count > queried);

        Assert.Contains(rig.Notices(), static text => text.Contains("key changed", StringComparison.Ordinal));
        Assert.Contains(other.Pub, await File.ReadAllTextAsync(PidFile.PathIn(rig.Paths), TestContext.Current.CancellationToken), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Listener_FileKey_PutsNoNsecInAnyLogPidRecordOrNotice()
    {
        var rig = NewRig();
        var broken = Corrupt(Nip19.EncodeNsec(Person.New().Secret));
        ToFile(rig, "default", rig.Me.Secret);
        PhoneDbHarness.Seed(
            rig.Db,
            "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ('broken', $nsec, 0, 0)",
            ("$nsec", broken)
        );
        var keys = Start(rig);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        await TickAsync(rig, keys, ListenerOptions.KeyReloadInterval);
        var pid = await File.ReadAllTextAsync(PidFile.PathIn(rig.Paths), TestContext.Current.CancellationToken);
        await _stop.CancelAsync();
        await _run!.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);

        Assert.Contains(rig.Me.Pub, pid, StringComparison.Ordinal);
        var seen = string.Join('\n', [pid, .. rig.Logs, .. rig.Notices()]);
        foreach (var secretText in new[] { broken, Nip19.EncodeNsec(rig.Me.Secret), Convert.ToHexStringLower(rig.Me.Secret) })
            Assert.DoesNotContain(secretText, seen, StringComparison.OrdinalIgnoreCase);
    }

    [Fact]
    public async Task Listener_FileKeyAndADaemonSession_MovesTheKeyToTheStoreAfterClaimingTheLock()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var vault = new SessionVault { Session = true };

        StartWith(rig, vault);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        Assert.Equal(Nip19.EncodeNsec(rig.Me.Secret), vault.Values[KeyStore.CredentialName("default")]);
        Assert.Equal(new KeyRow("default", null, 1, PhoneDbHarness.Start), rig.Db.GetKey("default"));
    }

    [Fact]
    public async Task Listener_StoreFailsAfterTheNumberKeyWasRead_StillSubscribesToTheNumber()
    {
        var rig = NewRig();
        _credentials.Set(KeyStore.CredentialName("default"), Nip19.EncodeNsec(rig.Me.Secret));
        ToStore(rig, "default");
        var keys = new CountingKeys(new KeyStore(rig.Db, _credentials)) { FailFirstLoadAll = true };

        _run = new ListenerRunner(rig.Options() with { Keys = keys }).RunAsync(_stop.Token);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        var pid = await File.ReadAllTextAsync(PidFile.PathIn(rig.Paths), TestContext.Current.CancellationToken);
        Assert.Contains(rig.Me.Pub, pid, StringComparison.Ordinal);
        var queried = rig.Pool.Queried.Count;
        await TickAsync(rig, keys, ListenerOptions.KeyReloadInterval);
        Assert.Equal(queried, rig.Pool.Queried.Count);
        Assert.DoesNotContain(rig.Notices(), static text => text.Contains("key", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Listener_StoreFailsRightAfterTheKeyMoved_StartsOnTheKeyThatMoved()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var vault = new SessionVault { Session = true, IsDown = () => rig.Db.GetKey("default") is { InStore: 1 } };

        StartWith(rig, vault);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2 || _run!.IsCompleted);

        Assert.False(_run!.IsCompleted, _run.Exception?.Message);
        Assert.Equal(1, rig.Db.GetKey("default")!.InStore);
        var pid = await File.ReadAllTextAsync(PidFile.PathIn(rig.Paths), TestContext.Current.CancellationToken);
        Assert.Contains(rig.Me.Pub, pid, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Listener_FileKeyAndNoSession_LeavesTheKeyInTheFile()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var vault = new SessionVault();

        StartWith(rig, vault);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        Assert.Empty(vault.Values);
        Assert.Equal(Nip19.EncodeNsec(rig.Me.Secret), rig.Db.GetKey("default")!.Nsec);
    }

    [Fact]
    public async Task Listener_FileKeyAndAnotherListenerHoldsTheLock_MovesNothing()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var vault = new SessionVault { Session = true };
        Directory.CreateDirectory(rig.Paths.PhoneRoot);
        await File.WriteAllTextAsync(LockClaim.PathIn(rig.Paths), Environment.ProcessId.ToString(), TestContext.Current.CancellationToken);
        rig.Seams = new LockSeams(static _ => HolderVerdict.Ours, null, null);

        StartWith(rig, vault);
        await _run!.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);

        Assert.Empty(vault.Values);
        Assert.Equal(Nip19.EncodeNsec(rig.Me.Secret), rig.Db.GetKey("default")!.Nsec);
    }

    [Fact]
    public async Task Listener_FileKeyASessionAndAnotherProcessHoldsTheKeyLock_FailsWithTheBusyTextAndMovesNothing()
    {
        var rig = NewRig();
        ToFile(rig, "default", rig.Me.Secret);
        var vault = new SessionVault { Session = true };
        Directory.CreateDirectory(rig.Paths.PhoneRoot);
        using var held = FileLock.TryAcquire(rig.Paths.PhoneRoot, "number-key.lock");
        Assert.NotNull(held);
        var keys = new KeyStore(rig.Db, vault);
        var ensurer = new KeyEnsurer(rig.Db, keys, vault, rig.Paths.PhoneRoot, null, TimeSpan.FromMilliseconds(200));
        _run = new ListenerRunner(rig.Options() with { Keys = keys, EnsureNumberKey = ensurer.EnsureAsync }).RunAsync(_stop.Token);

        var thrown = await Assert.ThrowsAsync<IOException>(async () =>
            await _run.WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken)
        );

        Assert.Equal("another dg process is making or moving the phone key; try again", thrown.Message);
        Assert.Empty(vault.Values);
        Assert.Equal(Nip19.EncodeNsec(rig.Me.Secret), rig.Db.GetKey("default")!.Nsec);
    }

    [Fact]
    public async Task Listener_NumberKeyAlreadyInTheStore_DoesNotRunThePromotion()
    {
        var rig = NewRig();
        var calls = 0;

        _run = new ListenerRunner(
            rig.Options() with
            {
                EnsureNumberKey = (_, _) =>
                {
                    calls++;
                    return ValueTask.FromResult(new LoadedKey(rig.Me.Secret, KeyStoreMode.Store));
                },
            }
        ).RunAsync(_stop.Token);
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        Assert.Equal(0, calls);
    }

    private void StartWith(ListenerRig rig, SessionVault vault)
    {
        var keys = new KeyStore(rig.Db, vault);
        _run = new ListenerRunner(
            rig.Options() with { Keys = keys, EnsureNumberKey = new KeyEnsurer(rig.Db, keys, vault, rig.Paths.PhoneRoot, null).EnsureAsync }
        ).RunAsync(_stop.Token);
    }

    private static string Corrupt(string nsec)
    {
        var at = "nsec1".Length + 2;
        return nsec[..at] + (nsec[at] == 'q' ? 'p' : 'q') + nsec[(at + 1)..];
    }

    [Fact]
    public async Task LoadAllAsync_FileKeyThatDoesNotDecode_IsUnreadableAndTheErrorTextHoldsNoNsec()
    {
        var rig = NewRig();
        var bad = Corrupt(Nip19.EncodeNsec(Person.New().Secret));
        PhoneDbHarness.Seed(rig.Db, "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ('bad', $nsec, 0, 0)", ("$nsec", bad));
        var keys = new KeyStore(rig.Db, _credentials);

        var loaded = await keys.LoadAllAsync(TestContext.Current.CancellationToken);
        var thrown = await Assert.ThrowsAsync<KeyException>(async () => await keys.LoadAsync("bad", TestContext.Current.CancellationToken));

        Assert.Contains("bad", loaded.Unreadable);
        Assert.Equal("the phone database does not hold a valid nsec for key \"bad\"", thrown.Message);
        Assert.DoesNotContain(bad, thrown.ToString(), StringComparison.Ordinal);
    }

    private static async Task QuietAsync(ListenerRig rig, int polls)
    {
        var last = "";
        var steady = 0;
        for (var tries = 0; steady < polls && tries < 750; tries++)
        {
            await Task.Delay(20, TestContext.Current.CancellationToken);
            var key = string.Concat(
                rig.Pool.Events.Count.ToString(System.Globalization.CultureInfo.InvariantCulture),
                TableDump.Fixture(rig.Db).ToJsonString()
            );
            steady = key == last ? steady + 1 : 0;
            last = key;
        }
    }

    private sealed class SessionVault : IKeyVault, Dg.Core.Credentials.ICredentialStore
    {
        public bool Session { get; init; }

        public Func<bool>? IsDown { get; init; }

        public Dictionary<string, string> Values { get; } = [];

        public ValueTask<bool> HasSessionAsync(CancellationToken cancellationToken) => ValueTask.FromResult(Session);

        public ValueTask<string?> GetAsync(string name, CancellationToken cancellationToken) =>
            IsDown?.Invoke() == true
                ? throw new IOException("the dg daemon is not running")
                : ValueTask.FromResult(Values.TryGetValue(name, out var value) ? value : null);

        public ValueTask SetAsync(string name, string value, CancellationToken cancellationToken)
        {
            Values[name] = value;
            return ValueTask.CompletedTask;
        }

        public ValueTask GrantAsync(string prefix, CancellationToken cancellationToken) => ValueTask.CompletedTask;

        public ValueTask<bool> DeleteAsync(string name, CancellationToken cancellationToken) =>
            ValueTask.FromResult(Values.Remove(name));
    }

    private sealed class CountingKeys(IKeySource inner) : IKeySource
    {
        private int _loadAllCalls;

        public int LoadAllCalls => Volatile.Read(ref _loadAllCalls);

        public bool FailFirstLoadAll { get; init; }

        public ValueTask<LoadedKey?> LoadAsync(string id, CancellationToken cancellationToken) =>
            inner.LoadAsync(id, cancellationToken);

        public ValueTask<LoadedKeys> LoadAllAsync(CancellationToken cancellationToken)
        {
            if (Interlocked.Increment(ref _loadAllCalls) == 1 && FailFirstLoadAll)
                return ValueTask.FromResult(new LoadedKeys([], ["default"]));
            return inner.LoadAllAsync(cancellationToken);
        }

        public ValueTask<LoadedKey?> LoadNumberKeyAsync(CancellationToken cancellationToken) =>
            inner.LoadNumberKeyAsync(cancellationToken);
    }
}
