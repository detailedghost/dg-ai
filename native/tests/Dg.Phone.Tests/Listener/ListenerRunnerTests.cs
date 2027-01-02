using System.Text.Json;
using Dg.Phone.Listener;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Listener;

public sealed class ListenerRunnerTests : IDisposable
{
    private readonly ListenerRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private string PidPath => PidFile.PathIn(_rig.Paths);

    private string LockPath => LockClaim.PathIn(_rig.Paths);

    private async Task StartedAsync()
    {
        _rig.Start_();
        await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count >= 2);
    }

    [Fact]
    public async Task RunAsync_Starting_ClaimsTheLockAndWritesThePidRecord()
    {
        await StartedAsync();

        Assert.Equal("4242", await File.ReadAllTextAsync(LockPath, TestContext.Current.CancellationToken));
        using var pid = JsonDocument.Parse(await File.ReadAllTextAsync(PidPath, TestContext.Current.CancellationToken));
        var root = pid.RootElement;
        Assert.Equal(4242, root.GetProperty("pid").GetInt32());
        Assert.Equal("9.9.9", root.GetProperty("version").GetString());
        Assert.Equal([ListenerRig.RelayUrl], root.GetProperty("relays").EnumerateArray().Select(static r => r.GetString()));
        Assert.Equal("default", root.GetProperty("keyPubs")[0].GetProperty("id").GetString());
        Assert.Equal(_rig.Me.Pub, root.GetProperty("keyPubs")[0].GetProperty("pub").GetString());
        Assert.Equal(["hook"], root.GetProperty("hook").GetProperty("argv").EnumerateArray().Select(static a => a.GetString()));
        Assert.Equal(2, root.GetProperty("hook").GetProperty("timeoutS").GetInt32());
    }

    [Fact]
    public async Task RunAsync_Stopped_RemovesThePidFileAndReleasesTheLock()
    {
        await StartedAsync();

        await _rig.StopAsync();

        Assert.False(File.Exists(PidPath));
        Assert.False(File.Exists(LockPath));
        Assert.Equal(0, _rig.Pool.LiveListeners);
    }

    [Fact]
    public async Task RunAsync_FirstFetchFails_ClosesThePublishPoolAndTheRelays()
    {
        var pools = 0;
        await using var publish = new FakePool();
        _rig.Pool.OnQuery = static (_, _, _) => throw new IOException("relay down");

        await Assert.ThrowsAsync<IOException>(() =>
            new ListenerRunner(
                _rig.Options() with { CreatePool = () => pools++ == 0 ? _rig.Pool : publish }
            ).RunAsync(TestContext.Current.CancellationToken)
        );

        Assert.Equal(2, pools);
        Assert.True(publish.IsDisposed);
        Assert.NotEmpty(_rig.Pool.Closed);
    }

    [Fact]
    public async Task RunAsync_AnotherListenerHoldsTheLock_ReturnsWithoutStarting()
    {
        Directory.CreateDirectory(_rig.Paths.PhoneRoot);
        await File.WriteAllTextAsync(LockPath, Environment.ProcessId.ToString(), TestContext.Current.CancellationToken);
        _rig.Seams = new LockSeams(static _ => HolderVerdict.Ours, null, null);

        _rig.Start_();
        await _rig.Running!.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.Empty(_rig.Pool.Queried);
        Assert.False(File.Exists(PidPath));
    }

    [Fact]
    public async Task RunAsync_LiveWrapFromAContact_StoresTheRowAndRunsTheHook()
    {
        await StartedAsync();

        _rig.Pool.Deliver(_rig.FromPeer("hello there", ListenerRig.Start - 5));
        await _rig.WaitUntilAsync(() => _rig.HookCommand.Calls == 1);

        using var payload = JsonDocument.Parse(_rig.HookCommand.Payloads[0]);
        Assert.Equal("hello there", payload.RootElement.GetProperty("text").GetString());
        Assert.Equal(_rig.Peer.Npub, payload.RootElement.GetProperty("from").GetString());
    }

    [Fact]
    public async Task RunAsync_MessagesWaitingAtStart_ReachTheHookOldestFirst()
    {
        var newer = _rig.FromPeer("second", ListenerRig.Start - 10);
        var older = _rig.FromPeer("first", ListenerRig.Start - 100);
        _rig.Pool.Events.Add(newer);
        _rig.Pool.Events.Add(older);

        await StartedAsync();
        await _rig.WaitUntilAsync(() => _rig.HookCommand.Calls == 2);

        Assert.Equal(
            ["first", "second"],
            _rig.HookCommand.Payloads.Select(static p => JsonDocument.Parse(p).RootElement.GetProperty("text").GetString())
        );
    }

    [Fact]
    public async Task RunAsync_NoHookConfigured_StoresMessagesAndRunsNothing()
    {
        using var quiet = new ListenerRig(hook: false);
        quiet.Start_();
        await quiet.WaitUntilAsync(() => quiet.Pool.Queried.Count >= 2);

        quiet.Pool.Deliver(quiet.FromPeer("hi", ListenerRig.Start - 5));
        await quiet.WaitUntilAsync(() => quiet.Count("SELECT COUNT(*) AS n FROM messages WHERE sender != 'phone'") == 1);

        Assert.Equal(0, quiet.HookCommand.Calls);
        await quiet.StopAsync();
    }

    [Fact]
    public async Task RunAsync_NewKeyAppears_ResubscribesRewritesThePidAndNotesTheDrift()
    {
        await StartedAsync();
        var second = Person.New();
        PhoneDbHarness.SeedKey(_rig.Db, "extra", ListenerRig.Start);
        _rig.Keys.Set("extra", second.Secret);
        var before = _rig.Pool.Queried.Count;

        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count > before);
        await _rig.WaitUntilAsync(() => File.ReadAllText(PidPath).Contains("extra", StringComparison.Ordinal));

        using var pid = JsonDocument.Parse(await File.ReadAllTextAsync(PidPath, TestContext.Current.CancellationToken));
        Assert.Equal(2, pid.RootElement.GetProperty("keyPubs").GetArrayLength());
        Assert.Contains(_rig.Notices(), static text => text.Contains("key changed", StringComparison.Ordinal));
    }

    [Fact]
    public async Task RunAsync_NoKeyRowChanges_LoadsTheKeysAndLooksForAgentsOnTheirOwnGaps()
    {
        using var rig = new ListenerRig(roster: true, hook: false);
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        async Task<(int Loads, int Looks)> TickAsync(int times)
        {
            for (var tick = 0; tick < times; tick++)
            {
                rig.Time.Advance(ListenerOptions.KeyWatchInterval);
                await Task.Delay(60, TestContext.Current.CancellationToken);
            }
            return (rig.Keys.LoadAllCalls, rig.Discovery.Calls);
        }

        Assert.Equal((1, 1), await TickAsync(1));
        Assert.Equal((1, 1), await TickAsync(5));
        Assert.Equal((1, 2), await TickAsync(1));
        PhoneDbHarness.SeedKey(rig.Db, "extra", ListenerRig.Start);
        Assert.Equal((2, 2), await TickAsync(1));
        Assert.Equal((2, 4), await TickAsync(11));
        Assert.Equal((3, 4), await TickAsync(1));
        await rig.StopAsync();
    }

    [Fact]
    public async Task RunAsync_ThirtyMinutes_RetiresKeysAndDropsThemFromTheSubscriptionInTheSameCheck()
    {
        using var rig = new ListenerRig(roster: true, hook: false);
        PhoneDbHarness.SeedKey(rig.Db, "agent-old", ListenerRig.Start);
        rig.Keys.Set("agent-old", Person.New().Secret);
        var calls = 0;
        rig.RetireKeys = (_, _) =>
        {
            calls++;
            rig.Keys.Remove("agent-old");
            PhoneDbHarness.Seed(rig.Db, "DELETE FROM keys WHERE id = 'agent-old'");
            return ValueTask.CompletedTask;
        };
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        Assert.Contains("agent-old", await File.ReadAllTextAsync(PidFile.PathIn(rig.Paths), TestContext.Current.CancellationToken), StringComparison.Ordinal);

        rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await rig.WaitUntilAsync(() => rig.Discovery.Calls == 1);
        await Task.Delay(100, TestContext.Current.CancellationToken);
        Assert.Equal(0, calls);
        for (var tick = 0; tick < 20 && calls == 0; tick++)
        {
            rig.Time.Advance(ListenerOptions.RetireInterval);
            await Task.Delay(100, TestContext.Current.CancellationToken);
        }

        Assert.Equal(1, calls);
        await rig.WaitUntilAsync(() => !File.ReadAllText(PidFile.PathIn(rig.Paths)).Contains("agent-old", StringComparison.Ordinal));
        Assert.Contains(rig.Notices(), static text => text == "key changed");
        await rig.StopAsync();
    }

    [Fact]
    public async Task RunAsync_OldKeyCopyCannotLeaveTheWal_ReportsItOnce()
    {
        await StartedAsync();
        using var reader = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={PhoneDb.PathIn(_rig.Paths)};Pooling=False");
        reader.Open();
        PhoneDbHarness.Execute(reader, "BEGIN");
        using (var read = reader.CreateCommand())
        {
            read.CommandText = "SELECT COUNT(*) FROM keys";
            read.ExecuteScalar();
        }
        _rig.Db.SetJson("key_checkpoint_pending", "\"first\"");

        for (var tick = 0; tick < 3; tick++)
        {
            var before = _rig.Keys.LoadAllCalls;
            _rig.Time.Advance(ListenerOptions.KeyReloadInterval);
            await _rig.WaitUntilAsync(() => _rig.Keys.LoadAllCalls > before);
        }

        Assert.Equal(1, _rig.CountLogs(static line => line == "phone: the old copy of the phone key is still in phone.db-wal; dg tries again at each key check"));
    }

    [Fact]
    public async Task RunAsync_KeyBecomesUnreadable_KeepsTheHeldKeyAndDoesNotResubscribe()
    {
        await StartedAsync();
        _rig.Keys.Failing.Add("default");
        var before = _rig.Pool.Queried.Count;
        var loads = _rig.Keys.LoadAllCalls;

        _rig.Time.Advance(ListenerOptions.KeyReloadInterval);
        await _rig.WaitUntilAsync(() => _rig.Keys.LoadAllCalls > loads);
        await Task.Delay(200, TestContext.Current.CancellationToken);

        Assert.Equal(before, _rig.Pool.Queried.Count);
        Assert.Contains(_rig.Me.Pub, await File.ReadAllTextAsync(PidPath, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task RunAsync_RelaysChange_CatchesUpOnTheNewSetAndRewritesThePid()
    {
        await StartedAsync();
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(_rig.Peer.Npub, "alice", ["wss://other.example"], "default", ListenerRig.Start, "accept", null, null, null)
        );
        _rig.Db.SetJson("relays", "[\"wss://other.example\"]");
        PhoneStore.BumpAdmissionEpoch(_rig.Db);
        var before = _rig.Pool.Queried.Count;

        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await _rig.WaitUntilAsync(() => File.ReadAllText(PidPath).Contains("other.example", StringComparison.Ordinal));

        Assert.True(_rig.Pool.Queried.Count > before);
        Assert.Contains(_rig.Pool.Closed, static relays => relays.Contains("wss://relay.example"));
    }

    [Fact]
    public async Task RunAsync_CatchUpAfterARelayChangeFails_DoesNotRetargetAgainOnTheNextTick()
    {
        await StartedAsync();
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(_rig.Peer.Npub, "alice", ["wss://other.example"], "default", ListenerRig.Start, "accept", null, null, null)
        );
        _rig.Db.SetJson("relays", "[\"wss://other.example\"]");
        PhoneStore.BumpAdmissionEpoch(_rig.Db);
        var queries = 0;
        _rig.Pool.OnQuery = (_, _, _) =>
            Interlocked.Increment(ref queries) == 2
                ? throw new IOException("relay down")
                : ValueTask.FromResult<IReadOnlyList<NostrEvent>>([]);
        var before = _rig.Pool.Queried.Count;

        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await _rig.WaitUntilAsync(() => Volatile.Read(ref queries) == 2);
        await _rig.WaitUntilAsync(() => _rig.Pool.Closed.Any(static relays => relays.Contains("wss://relay.example")));
        var settled = _rig.Pool.Queried.Count;
        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await Task.Delay(300, TestContext.Current.CancellationToken);

        Assert.True(settled > before);
        Assert.Equal(settled, _rig.Pool.Queried.Count);
        Assert.Equal(2, Volatile.Read(ref queries));
    }

    [Fact]
    public async Task RunAsync_AdmissionEpochBumps_ReplaysACatchUpWithoutChangingRelays()
    {
        await StartedAsync();
        PhoneStore.BumpAdmissionEpoch(_rig.Db);
        var before = _rig.Pool.Queried.Count;

        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count > before);

        Assert.All(_rig.Pool.Closed, static relays => Assert.Empty(relays));
    }

    [Fact]
    public async Task RunAsync_MoreWaitingMessagesThanOnePage_ReadsTheRestOnTheNextTick()
    {
        _rig.Pool.Events.Add(_rig.FromPeer("oldest", ListenerRig.Start - 9000));
        for (var index = 0; index < InboxFilters.CatchUpLimit; index++)
            _rig.Pool.Events.Add(
                new NostrEvent
                {
                    Id = $"{index:x64}",
                    Pubkey = new string('a', 64),
                    CreatedAt = ListenerRig.Start - 500,
                    Kind = NostrKinds.GiftWrap,
                    Tags = [["p", new string('b', 64)], ["p", _rig.Me.Pub]],
                    Content = "junk",
                }
            );
        await StartedAsync();
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) AS n FROM messages WHERE sender != 'phone'"));

        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await _rig.WaitUntilAsync(() => _rig.Pool.Queried.Count >= 3);
        _rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await _rig.WaitUntilAsync(() => _rig.Count("SELECT COUNT(*) AS n FROM messages WHERE text = 'oldest'") == 1);
    }

    [Fact]
    public async Task RunAsync_ThirtyMinutes_PrunesAndRetriesStuckHooks()
    {
        await StartedAsync();
        _rig.Db.AddMessage(PhoneDbHarness.Message("stuck", ListenerRig.Start - 20, _rig.Peer.Npub));
        PhoneDbHarness.Seed(_rig.Db, "UPDATE messages SET attempts = 5 WHERE id = 'stuck'");
        var calls = _rig.HookCommand.Calls;

        _rig.Time.Advance(ListenerOptions.StuckRetryInterval);
        await _rig.WaitUntilAsync(() => _rig.HookCommand.Calls > calls);

        Assert.Contains(_rig.HookCommand.Ids(), static id => id == "stuck");
    }

    [Fact]
    public async Task RunAsync_SweepFailsOnce_LogsItAndPrunesAndRefreshesTheVaultOnTheNextTick()
    {
        using var rig = new ListenerRig(hook: false);
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);
        rig.Db.AddMessage(PhoneDbHarness.Message("old-phi", ListenerRig.Start - 100, rig.Peer.Npub));
        PhoneDbHarness.Seed(
            rig.Db,
            "UPDATE messages SET phi = 1, received_at = $at WHERE id = 'old-phi'",
            ("$at", ListenerRig.Start - PhoneDb.PhiTtlSeconds - 100)
        );
        PhoneDbHarness.Seed(rig.Db, "ALTER TABLE pending_threads RENAME TO pending_threads_off");

        rig.Time.Advance(ListenerOptions.StuckRetryInterval);
        await rig.WaitUntilAsync(() => rig.Logged(static line => line.StartsWith("phone: sweep failed: ", StringComparison.Ordinal)));
        var reads = rig.Vault.GrantReads;
        PhoneDbHarness.Seed(rig.Db, "ALTER TABLE pending_threads_off RENAME TO pending_threads");
        rig.Time.Advance(ListenerOptions.StuckRetryInterval);
        await rig.WaitUntilAsync(() => rig.Count("SELECT COUNT(*) AS n FROM messages WHERE id = 'old-phi'") == 0);
        await rig.WaitUntilAsync(() => rig.Vault.GrantReads > reads);

        await rig.StopAsync();
    }

    [Fact]
    public async Task RunAsync_StopDuringTheFirstCatchUp_ReleasesTheLockWithoutServing()
    {
        var gate = new TaskCompletionSource();
        _rig.Pool.OnQuery = async (_, _, ct) =>
        {
            await gate.Task.WaitAsync(ct);
            return [];
        };
        _rig.Start_();
        await _rig.WaitUntilAsync(() => File.Exists(LockPath));

        await _rig.StopAsync();

        Assert.False(File.Exists(LockPath));
        Assert.False(File.Exists(PidPath));
    }

    [Fact]
    public async Task RunAsync_KeyStoreThrowsAtStart_ReleasesTheLockAndSurfacesTheError()
    {
        _rig.Keys.Throws = true;

        _rig.Start_();
        await Assert.ThrowsAsync<IOException>(() => _rig.Running!);

        Assert.False(File.Exists(LockPath));
    }

    [Fact]
    public async Task RunAsync_PhiTextFromAContact_IsSealedIntoTheVaultNotStored()
    {
        await StartedAsync();
        await _rig.WaitUntilAsync(() => _rig.Vault.GrantReads >= 2);

        _rig.Pool.Deliver(_rig.FromPeer("blood pressure 120/80", ListenerRig.Start - 5, [Dg.Phone.Nostr.NostrTags.Phi, "1"]));
        await _rig.WaitUntilAsync(() => _rig.Count("SELECT COUNT(*) AS n FROM vault_items") == 1);

        Assert.Single(Directory.GetFiles(Path.Join(_rig.Paths.PhoneRoot, "vault")));
        Assert.DoesNotContain("blood pressure", string.Join('\n', _rig.HookCommand.Payloads));
    }

    private static List<NostrEvent> RosterWraps(ListenerRig rig) =>
        [.. rig.Pool.Events.Where(static wrap => wrap.Kind == NostrKinds.GiftWrap)];

    [Fact]
    public async Task RunAsync_RosterOnAndANewLocalAgent_PushesAnUpdateToThePairedMachineAfterTheQuietPeriod()
    {
        using var rig = new ListenerRig(roster: true, hook: false);
        rig.Discovery.Found.Add(new DiscoveredAgent("claude", "Ada", "ada", true));
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        rig.Time.Advance(ListenerOptions.KeyWatchInterval);
        await rig.WaitUntilAsync(() => RosterWraps(rig).Count > 0);

        var wrap = Assert.Single(RosterWraps(rig));
        var opened = Nip59.Unwrap(wrap, [rig.Peer.Key()]);
        Assert.Equal(NostrKinds.Roster, opened.Rumor!.Kind);
        Assert.Equal("update", opened.Rumor.Tags.First(tag => tag[0] == RosterDocument.IntentTag)[1]);
        var body = RosterDocument.Parse(opened.Rumor.Tags.First(tag => tag[0] == RosterDocument.BodyTag)[1])!;
        Assert.Equal(["ada"], body.Select(agent => agent.Handle));
        Assert.Equal("claude", body[0].Runtime);
        Assert.Equal(1, rig.Count("SELECT COUNT(*) AS n FROM identities"));
        await rig.StopAsync();
    }

    [Fact]
    public async Task RunAsync_RosterOff_SendsNoRosterAndMakesNoIdentity()
    {
        using var rig = new ListenerRig(roster: false, hook: false);
        rig.Discovery.Found.Add(new DiscoveredAgent("claude", "Ada", "ada", true));
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        var before = rig.Keys.LoadAllCalls;
        rig.Time.Advance(ListenerOptions.KeyReloadInterval);
        await rig.WaitUntilAsync(() => rig.Keys.LoadAllCalls >= before + 1);
        PhoneDbHarness.SeedKey(rig.Db, "extra", ListenerRig.Start);
        rig.Time.Advance(ListenerOptions.DiscoveryInterval);
        await rig.WaitUntilAsync(() => rig.Keys.LoadAllCalls >= before + 2);

        Assert.Empty(RosterWraps(rig));
        Assert.Equal(0, rig.Count("SELECT COUNT(*) AS n FROM identities"));
        await rig.StopAsync();
    }

    [Fact]
    public async Task RunAsync_PushFailures_LogOncePerDistinctMessageAndAgainAfterASuccess()
    {
        using var rig = new ListenerRig(roster: true, hook: false) { EnsureKeyFailure = new IOException("store down") };
        rig.Discovery.Found.Add(new DiscoveredAgent("claude", "Ada", "ada", true));
        rig.Start_();
        await rig.WaitUntilAsync(() => rig.Pool.Queried.Count >= 2);

        async Task TickAsync()
        {
            var before = rig.Keys.LoadAllCalls;
            rig.Time.Advance(ListenerOptions.KeyReloadInterval);
            await rig.WaitUntilAsync(() => rig.Keys.LoadAllCalls >= before + 1);
        }

        await TickAsync();
        await TickAsync();
        Assert.Equal(1, rig.CountLogs(static line => line == "phone: roster push failed: store down"));
        rig.EnsureKeyFailure = new IOException("other fault");
        await TickAsync();
        Assert.Equal(1, rig.CountLogs(static line => line == "phone: roster push failed: other fault"));
        rig.EnsureKeyFailure = null;
        await TickAsync();
        rig.Discovery.Found.Add(new DiscoveredAgent("claude", "Bob", "bob", false));
        rig.EnsureKeyFailure = new IOException("store down");
        await TickAsync();
        Assert.Equal(2, rig.CountLogs(static line => line == "phone: roster push failed: store down"));
        await rig.StopAsync();
    }
}
