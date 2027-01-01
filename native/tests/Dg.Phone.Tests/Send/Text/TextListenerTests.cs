using Dg.Phone.Local;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Local;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send.Text;

public sealed class TextListenerTests
{
    private static readonly byte[] PeerSecret = System.Security.Cryptography.SHA256.HashData("text:listener-peer"u8);

    private sealed class UnusedPool : IRelayPool
    {
        private int _calls;

        public int Calls => Volatile.Read(ref _calls);

        public IRelaySubscription Subscribe(IReadOnlyList<string> relays, RelayFilter filter, Action<Dg.Phone.Nostr.NostrEvent> onEvent)
        {
            Interlocked.Increment(ref _calls);
            throw new NotSupportedException();
        }

        public ValueTask<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>> QueryAsync(IReadOnlyList<string> relays, RelayFilter filter, TimeSpan maxWait, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _calls);
            throw new NotSupportedException();
        }

        public ValueTask<IReadOnlyList<PublishAck>> PublishAsync(IReadOnlyList<string> relays, Dg.Phone.Nostr.NostrEvent value, TimeSpan confirm, CancellationToken cancellationToken)
        {
            Interlocked.Increment(ref _calls);
            throw new NotSupportedException();
        }

        public void Close(IReadOnlyList<string> relays) => Interlocked.Increment(ref _calls);
    }

    private sealed class Host : IAsyncDisposable
    {
        private readonly PhoneDb _db;
        private readonly IRelayPool _pool;

        public Host(TextRig rig, string relay, IRelayPool? pool = null)
        {
            _pool = pool ?? new RelayPool(TimeProvider.System);
            _db = PhoneDb.OpenAt(Path.Combine(rig.Paths.PhoneRoot, "phone.db"), rig.Paths.PhoneRoot, rig.Time) is Opened opened
                ? opened.Db
                : throw new InvalidOperationException("db did not open");
            Server = LocalServer.Start(
                new LocalServerOptions
                {
                    PhoneRoot = rig.Paths.PhoneRoot,
                    Db = _db,
                    Pool = _pool,
                    OwnRelays = () => [relay],
                    Time = TimeProvider.System,
                    Log = static _ => { },
                }
            ) ?? throw new InvalidOperationException("no local server");
            PhoneRoot = rig.Paths.PhoneRoot;
        }

        public LocalServer Server { get; }

        public string PhoneRoot { get; }

        public async ValueTask<LocalClient?> ConnectAsync(CancellationToken ct) =>
            await LiveClient.ConnectAsync(PhoneRoot, TestContext.Current.CancellationToken);

        public async ValueTask DisposeAsync()
        {
            await Server.DisposeAsync();
            if (_pool is IAsyncDisposable disposable)
                await disposable.DisposeAsync();
            _db.Dispose();
        }
    }

    [Fact]
    public async Task Run_LiveListener_SendsEachWrapThroughPublishAndTheVerbOpensNoRelayConnection()
    {
        await using var relay = new FakeRelay();
        using var rig = new TextRig();
        rig.SetRelays(relay.Url);
        rig.AddContact("velora", PeerSecret, relay.Url);
        await using var host = new Host(rig, relay.Url);
        var unused = new UnusedPool();

        var run = await rig.RunAsync(rig.Seams(unused, host.ConnectAsync), "+velora", "hi");

        Assert.Equal(0, run.Exit);
        Assert.EndsWith(",\"delivered\":false,\"via\":\"relay\"}\n", run.Stdout);
        var row = Assert.Single(rig.Rows());
        var id = System.Text.Json.Nodes.JsonNode.Parse(run.Stdout)!["id"]!.GetValue<string>();
        Assert.Contains(id, relay.PublishedIds);
        Assert.Contains($"\"id\":\"{id}\"", row);
        Assert.Equal(0, unused.Calls);
        Assert.Equal(1, relay.Accepted);
    }

    [Fact]
    public async Task Run_SocketClosesBeforeTheAnswer_PublishesTheSameWrapOnceAndWritesOneOutRow()
    {
        await using var relay = new FakeRelay();
        using var rig = new TextRig();
        rig.SetRelays(relay.Url);
        rig.AddContact("velora", PeerSecret, relay.Url);
        var host = new Host(rig, relay.Url);
        var client = await host.ConnectAsync(CancellationToken.None);
        Assert.NotNull(client);
        await host.DisposeAsync();

        var run = await rig.RunAsync(rig.Seams(connect: _ => ValueTask.FromResult<LocalClient?>(client)), "+velora", "hi");

        Assert.Equal(0, run.Exit);
        Assert.EndsWith(",\"via\":\"relay\"}\n", run.Stdout);
        var id = System.Text.Json.Nodes.JsonNode.Parse(run.Stdout)!["id"]!.GetValue<string>();
        Assert.Single(relay.PublishedIds, id);
        Assert.Single(rig.Rows());
    }

    [Fact]
    public async Task Run_NoCanonicalRelayAnywhere_FailsAsNoRelayAccepted()
    {
        await using var relay = new FakeRelay();
        using var rig = new TextRig();
        rig.SetRelays();
        rig.AddContact("velora", PeerSecret);
        await using var host = new Host(rig, "ws://10.0.0.1");

        var run = await rig.RunAsync(rig.Seams(new UnusedPool(), host.ConnectAsync), "+velora", "hi");

        Assert.Equal(1, run.Exit);
        Assert.Equal("dg agent: no relay accepted the message\n", run.Stderr);
        Assert.Empty(rig.Rows());
        Assert.Empty(relay.PublishedIds);
    }

    private sealed class GatePool(int target) : IRelayPool
    {
        private readonly TaskCompletionSource _open = new(TaskCreationOptions.RunContinuationsAsynchronously);
        private readonly HashSet<string> _seen = [];

        public bool Opened => _open.Task.IsCompleted;

        public IRelaySubscription Subscribe(IReadOnlyList<string> relays, RelayFilter filter, Action<Dg.Phone.Nostr.NostrEvent> onEvent) =>
            throw new NotSupportedException();

        public ValueTask<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>> QueryAsync(IReadOnlyList<string> relays, RelayFilter filter, TimeSpan maxWait, CancellationToken cancellationToken) =>
            ValueTask.FromResult<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>>([]);

        public async ValueTask<IReadOnlyList<PublishAck>> PublishAsync(IReadOnlyList<string> relays, Dg.Phone.Nostr.NostrEvent value, TimeSpan confirm, CancellationToken cancellationToken)
        {
            lock (_seen)
            {
                _seen.Add(value.Id!);
                if (_seen.Count >= target)
                    _open.TrySetResult();
            }
            try
            {
                await _open.Task.WaitAsync(TimeSpan.FromSeconds(5), cancellationToken);
            }
            catch (TimeoutException) { }
            return [.. relays.Select(_ => new PublishAck(Opened))];
        }

        public void Close(IReadOnlyList<string> relays) { }
    }

    [Fact]
    public async Task Run_GroupWithALiveListener_SendsTheMembersOverSeparateConnectionsAtTheSameTime()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        var a = rig.AddContact("velora", PeerSecret, "wss://a.example");
        var b = rig.AddContact("tamsin", System.Security.Cryptography.SHA256.HashData("text:listener-peer-2"u8), "wss://b.example");
        rig.AddGroup("#ops", "standup", a, b);
        var gate = new GatePool(3);
        var host = new Host(rig, "wss://own.example", gate);
        await using var _ = host;
        var connects = 0;

        var run = await rig.RunAsync(
            rig.Seams(new UnusedPool(), connectAt: async (root, ct) =>
            {
                Interlocked.Increment(ref connects);
                return await host.ConnectAsync(ct);
            }),
            "#ops",
            "morning"
        );

        Assert.True(gate.Opened);
        Assert.Equal(0, run.Exit);
        Assert.True(connects >= 3);
        Assert.Equal(3, System.Text.Json.Nodes.JsonNode.Parse(run.Stdout)!["members"]!.AsArray().Count(m => m!["via"]!.GetValue<string>() == "relay"));
    }

    [Fact]
    public async Task Run_ListenerStallsAfterTheHandshake_PublishesTheSameWrapItself()
    {
        await using var relay = new FakeRelay { Ok = OkMode.Silent };
        using var rig = new TextRig();
        rig.SetRelays(relay.Url);
        rig.AddContact("velora", PeerSecret, relay.Url);
        await using var host = new Host(rig, relay.Url);
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool, host.ConnectAsync, listenerLimit: TimeSpan.FromMilliseconds(300)), "+velora", "hi");

        Assert.Equal(0, run.Exit);
        var report = System.Text.Json.Nodes.JsonNode.Parse(run.Stdout)!;
        Assert.Equal([relay.Url], report["relays_ok"]!.AsArray().Select(n => n!.GetValue<string>()));
        Assert.Equal([(relay.Url, report["id"]!.GetValue<string>())], pool.Published.ToArray());
        Assert.Single(rig.Rows());
    }

    [Fact]
    public async Task Run_ListenerCannotPublish_PublishesTheSameWrapItself()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://card.example");
        await using var host = new Host(rig, "wss://own.example", new UnusedPool());
        var pool = new ScriptedPool(TimeProvider.System);

        var run = await rig.RunAsync(rig.Seams(pool, host.ConnectAsync), "+velora", "hi");

        Assert.Equal(0, run.Exit);
        Assert.Equal(["wss://card.example", "wss://own.example"], pool.Published.Select(p => p.Relay).Order(StringComparer.Ordinal));
        Assert.Single(rig.Rows());
    }

    private sealed class ConfirmPool : IRelayPool
    {
        public TimeSpan? Seen { get; private set; }

        public IRelaySubscription Subscribe(IReadOnlyList<string> relays, RelayFilter filter, Action<Dg.Phone.Nostr.NostrEvent> onEvent) =>
            throw new NotSupportedException();

        public ValueTask<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>> QueryAsync(IReadOnlyList<string> relays, RelayFilter filter, TimeSpan maxWait, CancellationToken cancellationToken) =>
            ValueTask.FromResult<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>>([]);

        public ValueTask<IReadOnlyList<PublishAck>> PublishAsync(IReadOnlyList<string> relays, Dg.Phone.Nostr.NostrEvent value, TimeSpan confirm, CancellationToken cancellationToken)
        {
            Seen = confirm;
            return ValueTask.FromResult<IReadOnlyList<PublishAck>>([.. relays.Select(_ => new PublishAck(true))]);
        }

        public void Close(IReadOnlyList<string> relays) { }
    }

    [Fact]
    public async Task Run_SenderHasAConfirmSetting_TheListenerPublishesWithThatWindow()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        rig.Db.SetJson(PhoneStore.PublishConfirmSetting, "23000");
        var confirm = new ConfirmPool();
        await using var host = new Host(rig, "wss://own.example", confirm);

        var run = await rig.RunAsync(rig.Seams(new UnusedPool(), host.ConnectAsync), "+velora", "hi");

        Assert.Equal(0, run.Exit);
        Assert.Equal(TimeSpan.FromMilliseconds(23_000), confirm.Seen);
    }

    [Fact]
    public async Task Run_PublishConfirmOverrideIsSet_DoesNotUseTheListener()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        rig.Env["DG_PHONE_PUBLISH_CONFIRM_MS"] = "20000";
        var connects = 0;

        var run = await rig.RunAsync(
            rig.Seams(new ScriptedPool(TimeProvider.System), connectAt: (_, _) => { Interlocked.Increment(ref connects); return ValueTask.FromResult<LocalClient?>(null); }),
            "+velora",
            "hi"
        );

        Assert.Equal(0, run.Exit);
        Assert.Equal(0, connects);
    }

    private sealed class StallPool : IRelayPool
    {
        private readonly HashSet<string> _ids = [];

        public int Publishes
        {
            get
            {
                lock (_ids)
                    return _ids.Count;
            }
        }

        public IRelaySubscription Subscribe(IReadOnlyList<string> relays, RelayFilter filter, Action<Dg.Phone.Nostr.NostrEvent> onEvent) =>
            throw new NotSupportedException();

        public ValueTask<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>> QueryAsync(IReadOnlyList<string> relays, RelayFilter filter, TimeSpan maxWait, CancellationToken cancellationToken) =>
            ValueTask.FromResult<IReadOnlyList<Dg.Phone.Nostr.NostrEvent>>([]);

        public async ValueTask<IReadOnlyList<PublishAck>> PublishAsync(IReadOnlyList<string> relays, Dg.Phone.Nostr.NostrEvent value, TimeSpan confirm, CancellationToken cancellationToken)
        {
            lock (_ids)
                _ids.Add(value.Id!);
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
            return [];
        }

        public void Close(IReadOnlyList<string> relays) { }
    }

    [Fact]
    public async Task Run_ListenerStallsOnTheFirstBatch_LaterWrapsGoStraightToTheRouter()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        List<string> npubs = [];
        for (var i = 0; i < 6; i++)
            npubs.Add(rig.AddContact($"m{i}", System.Security.Cryptography.SHA256.HashData([(byte)i, 9]), $"wss://r{i}.example"));
        rig.AddGroup("#big", "all", [.. npubs]);
        var stall = new StallPool();
        await using var host = new Host(rig, "wss://own.example", stall);

        var run = await rig.RunAsync(
            rig.Seams(new ScriptedPool(TimeProvider.System), host.ConnectAsync, listenerLimit: TimeSpan.FromMilliseconds(300)),
            "#big",
            "hello"
        );

        Assert.Equal(0, run.Exit);
        Assert.True(stall.Publishes <= RoomFanoutWidth, $"{stall.Publishes} wraps reached the stalled listener");
    }

    private const int RoomFanoutWidth = 4;

    [Fact]
    public async Task Run_AnOldFileCannotBeRemoved_SavesTheRowAndExitsZero()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix folder modes");
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        var folder = Directory.CreateDirectory(Path.Join(rig.Paths.PhoneRoot, "outbox"));
        var old = Path.Join(folder.FullName, new string('a', 64));
        await File.WriteAllTextAsync(old, "old", TestContext.Current.CancellationToken);
        File.SetLastWriteTimeUtc(old, DateTime.UtcNow.AddDays(9000));
        var pool = new ScriptedPool(TimeProvider.System)
        {
            Accepts = _ =>
            {
                File.SetLastWriteTimeUtc(old, DateTime.UtcNow.AddDays(-9000));
                Block(folder);
                return true;
            },
        };

        var run = await rig.RunAsync(rig.Seams(pool), "+velora", "hi");
        Unblock(folder);

        Assert.Equal((0, ""), (run.Exit, run.Stderr));
        Assert.Equal(1L, Dg.Phone.Tests.Receive.TableDump.Rows(rig.Db, "SELECT COUNT(*) AS n FROM messages WHERE text = 'hi'")[0]["n"]);
    }

    [System.Runtime.Versioning.UnsupportedOSPlatformGuard("windows")]
    private static bool HasModes => !OperatingSystem.IsWindows();

    private static void Block(DirectoryInfo folder)
    {
        if (HasModes)
            folder.UnixFileMode = UnixFileMode.UserRead | UnixFileMode.UserExecute;
    }

    private static void Unblock(DirectoryInfo folder)
    {
        if (HasModes)
            folder.UnixFileMode = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;
    }

    [Theory]
    [InlineData("ABORT, 'no'")]
    [InlineData("IGNORE")]
    public async Task Run_SavingTheRowFails_PrintsTheJsonThenOneStderrLineAndExitsOne(string raise)
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        Dg.Phone.Tests.Store.PhoneDbHarness.Execute(rig.Db.Connection, $"CREATE TRIGGER no_rows BEFORE INSERT ON messages BEGIN SELECT RAISE({raise}); END");

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), "+velora", "hi");

        Assert.Equal(1, run.Exit);
        Assert.StartsWith("{\"handle\":\"+velora\"", run.Stdout);
        Assert.Equal("dg agent: the message was sent but could not be saved\n", run.Stderr);
    }

    [Fact]
    public async Task Run_TheListenerSavedTheRowFirst_ExitsZero()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        Dg.Phone.Tests.Store.PhoneDbHarness.Execute(
            rig.Db.Connection,
            """
            CREATE TRIGGER saved_first BEFORE INSERT ON messages BEGIN
                INSERT INTO messages (id, direction, ts, sender, contact, text, received_at)
                VALUES (NEW.id, NEW.direction, NEW.ts, NEW.sender, NEW.contact, NEW.text, NEW.received_at);
            END
            """
        );

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), "+velora", "hi");

        Assert.Equal((0, ""), (run.Exit, run.Stderr));
    }

    [Fact]
    public async Task Run_AHeldReceiptFailsAfterTheRowIsSaved_ExitsZero()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        Dg.Phone.Tests.Store.PhoneDbHarness.Execute(
            rig.Db.Connection,
            """
            CREATE TRIGGER early AFTER INSERT ON messages BEGIN
                INSERT INTO early_receipts (id, signer, recipient, at) VALUES (NEW.id, 'npub1other', NEW.sender, NEW.received_at);
            END;
            CREATE TRIGGER keep_early BEFORE DELETE ON early_receipts BEGIN SELECT RAISE(ABORT, 'busy'); END;
            """
        );

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), "+velora", "hi");

        Assert.Equal((0, ""), (run.Exit, run.Stderr));
        Assert.Equal(1L, Dg.Phone.Tests.Receive.TableDump.Rows(rig.Db, "SELECT COUNT(*) AS n FROM messages WHERE text = 'hi'")[0]["n"]);
    }

    [Fact]
    public async Task Run_TheDatabaseFailsAfterTheRowIsSaved_ExitsZero()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddContact("velora", PeerSecret, "wss://a.example");
        var seams = rig.Seams(
            new ScriptedPool(TimeProvider.System),
            onOpen: db =>
                db.MessageCommitted += _ =>
                    Dg.Phone.Tests.Store.PhoneDbHarness.Execute(rig.Db.Connection, "ALTER TABLE messages RENAME TO saved")
        );

        var run = await rig.RunAsync(seams, "+velora", "hi");

        Assert.Equal((0, ""), (run.Exit, run.Stderr));
        Assert.Equal(1L, Dg.Phone.Tests.Receive.TableDump.Rows(rig.Db, "SELECT COUNT(*) AS n FROM saved WHERE text = 'hi'")[0]["n"]);
    }

    private sealed class StuckStream : MemoryStream
    {
        private readonly ManualResetEventSlim _release = new();

        public override void Write(ReadOnlySpan<byte> buffer) => _release.Wait();

        public override void Write(byte[] buffer, int offset, int count) => _release.Wait();

        protected override void Dispose(bool disposing)
        {
            _release.Set();
            base.Dispose(disposing);
        }
    }

    private sealed class ClosedStream : MemoryStream
    {
        public override void Write(ReadOnlySpan<byte> buffer) => throw new IOException("Broken pipe");

        public override void Write(byte[] buffer, int offset, int count) => throw new IOException("Broken pipe");
    }

    [Theory]
    [InlineData("+velora")]
    [InlineData("#ops")]
    public async Task Run_TheOutputIsClosed_KeepsTheRowExitsZeroAndSaysNotToSendAgain(string target)
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddGroup("#ops", "s", rig.AddContact("velora", PeerSecret, "wss://a.example"));
        using var closed = new ClosedStream();

        var run = await rig.RunAsync(rig.Seams(new ScriptedPool(TimeProvider.System)), closed, [target, "hi"]);

        Assert.Equal((0, "dg agent: the message was sent but its result could not be printed; do not send it again\n"), (run.Exit, run.Stderr));
        Assert.Equal(1L, Dg.Phone.Tests.Receive.TableDump.Rows(rig.Db, "SELECT COUNT(*) AS n FROM messages WHERE text = 'hi'")[0]["n"]);
    }

    [Theory]
    [InlineData("+velora")]
    [InlineData("#ops")]
    public async Task Run_TheOutputIsNeverDrained_StopsWaitingKeepsTheRowAndSaysNotToSendAgain(string target)
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        rig.AddGroup("#ops", "s", rig.AddContact("velora", PeerSecret, "wss://a.example"));
        using var stuck = new StuckStream();

        var run = await rig.RunAsync(
            rig.Seams(new ScriptedPool(TimeProvider.System), printWait: TimeSpan.FromMilliseconds(50)),
            stuck,
            [target, "hi"]
        );

        Assert.Equal((0, "dg agent: the message was sent but its result could not be printed; do not send it again\n"), (run.Exit, run.Stderr));
        Assert.Equal(1L, Dg.Phone.Tests.Receive.TableDump.Rows(rig.Db, "SELECT COUNT(*) AS n FROM messages WHERE text = 'hi'")[0]["n"]);
    }

    [Fact]
    public async Task Run_TheOutputIsClosedAndAMemberIsBehind_ReportsBothOnStderr()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        var a = rig.AddContact("velora", PeerSecret, "wss://a.example");
        var b = rig.AddContact("tamsin", System.Security.Cryptography.SHA256.HashData("text:behind"u8), "wss://b.example");
        rig.AddGroup("#ops", "s", a, b);
        using var closed = new ClosedStream();
        var pool = new ScriptedPool(TimeProvider.System) { Accepts = relay => relay == "wss://a.example" };

        var run = await rig.RunAsync(rig.Seams(pool), closed, ["#ops", "hi"]);

        Assert.Equal(1, run.Exit);
        Assert.Contains("its result could not be printed", run.Stderr);
        Assert.Contains("members behind: +tamsin", run.Stderr);
    }

    [Fact]
    public async Task Run_SavingFailsAndAMemberIsBehind_ReportsBothOnStderr()
    {
        using var rig = new TextRig();
        rig.SetRelays("wss://own.example");
        var a = rig.AddContact("velora", PeerSecret, "wss://a.example");
        var b = rig.AddContact("tamsin", System.Security.Cryptography.SHA256.HashData("text:behind"u8), "wss://b.example");
        rig.AddGroup("#ops", "s", a, b);
        Dg.Phone.Tests.Store.PhoneDbHarness.Execute(rig.Db.Connection, "CREATE TRIGGER no_rows BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'no'); END");
        var pool = new ScriptedPool(TimeProvider.System) { Accepts = relay => relay == "wss://a.example" };

        var run = await rig.RunAsync(rig.Seams(pool), "#ops", "hi");

        Assert.Equal(1, run.Exit);
        Assert.Contains("the message was sent but could not be saved", run.Stderr);
        Assert.Contains("members behind: +tamsin", run.Stderr);
        Assert.StartsWith("{\"handle\":\"#ops\"", run.Stdout);
    }
}
