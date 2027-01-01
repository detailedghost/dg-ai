using System.Diagnostics;
using System.Text.Json;
using Dg.Core.Abstractions;
using Dg.Core.Plugins.Contract;
using Dg.Phone.Keys;
using Dg.Phone.Listener;
using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Read;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Read;

public sealed class ReadDecisionTests : IDisposable
{
    private const string Room = "0123456789abcdef";
    private const string Bob = "npub1bob";

    private readonly ReadRig _rig = new();
    private Process? _other;

    public void Dispose()
    {
        if (_other is not null)
        {
            _other.Kill();
            _other.WaitForExit();
            _other.Dispose();
        }
        _rig.Dispose();
    }

    private void SeedRoom()
    {
        PhoneStore.AddContact(_rig.Db, new ContactRecord(Bob, "bob", [], "default", PhoneDbHarness.Start, "accept", null, null, null));
        _rig.Db.InsertThread(new ThreadRow(Room, "#crew", "crew", "default", PhoneDbHarness.Start, "listen"));
    }

    private void AddRoomOut(string id, long ts, string peerExt) =>
        _rig.Db.AddMessage(new MessageWrite(id, "out", ts, "npub1me", Room, $"text of {id}", 0, ThreadId: Room, PeerExt: peerExt));

    private static string[] Ids(ReadResult result) =>
        [.. result.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(static line => JsonDocument.Parse(line).RootElement.GetProperty("id").GetString()!)];

    private List<(string Id, string Ext)> ExtReads()
    {
        List<(string, string)> rows = [];
        using var command = _rig.Db.Connection.CreateCommand();
        command.CommandText = "SELECT message_id, ext FROM ext_reads ORDER BY rowid";
        using var reader = command.ExecuteReader();
        while (reader.Read())
            rows.Add((reader.GetString(0), reader.GetString(1)));
        return rows;
    }

    [Fact]
    public async Task Run_LocalRoomRowWithTheKeyInTheStore_NamesThisMachineAsTheSender()
    {
        _rig.Db.InsertThread(new ThreadRow("t-local", "#local", "s", "default", PhoneDbHarness.Start, "new"));
        _rig.Db.AddMessage(new MessageWrite("local", "out", PhoneDbHarness.Start - 5, "npub1notafilekeyatall", "npub1notafilekeyatall", "hi", 0, ThreadId: "t-local", PeerExt: "kit"));

        var run = await _rig.RunAsync(_rig.Seams(), ["messages", "#local", "--as", "merc"]);

        Assert.Contains($"\"handle\":\"+{PhoneStore.ResolvedSelfName(_rig.Db)}/kit\"", run.Stdout);
    }

    [Fact]
    public async Task Unread_RoomOutRowOfAnotherExtension_PrintsOnceForTheOtherAgentAndMarksItRead()
    {
        SeedRoom();
        AddRoomOut("room-out", PhoneDbHarness.Start - 10, "agent-a1");
        var seams = _rig.Seams();

        var first = await _rig.RunAsync(seams, ["unread", "--as", "agent-a2"]);
        var again = await _rig.RunAsync(seams, ["unread", "--as", "agent-a2"]);
        var sender = await _rig.RunAsync(seams, ["unread", "--as", "agent-a1"]);
        var shared = await _rig.RunAsync(seams, ["unread"]);

        Assert.Equal(["room-out"], Ids(first));
        Assert.Empty(Ids(again));
        Assert.Empty(Ids(sender));
        Assert.Empty(Ids(shared));
        Assert.Equal([("room-out", "agent-a2")], ExtReads());
    }

    [Fact]
    public async Task Unread_RoomOutRowOfThisAgentOrNoAgentOrAOneToOneRow_NeverPrints()
    {
        SeedRoom();
        AddRoomOut("own", PhoneDbHarness.Start - 10, "agent-a2");
        _rig.Db.AddMessage(new MessageWrite("one", "out", PhoneDbHarness.Start - 9, "npub1me", Bob, "to bob", 0, Ext: "agent-a1", PeerExt: "agent-a3"));
        _rig.Db.AddMessage(new MessageWrite("nobody", "out", PhoneDbHarness.Start - 8, "npub1me", Room, "no ext", 0, ThreadId: Room));

        var result = await _rig.RunAsync(_rig.Seams(), ["unread", "--as", "agent-a2"]);

        Assert.Empty(Ids(result));
        Assert.Empty(ExtReads());
    }

    [Fact]
    public async Task Messages_RoomRowOfAnotherAgent_HasTheReadStateThatUnreadGives()
    {
        SeedRoom();
        AddRoomOut("theirs", PhoneDbHarness.Start - 10, "agent-a1");
        AddRoomOut("mine", PhoneDbHarness.Start - 9, "agent-a2");

        var before = await _rig.RunAsync(_rig.Seams(), ["messages", "--as", "agent-a2", "#crew"]);
        var unread = await _rig.RunAsync(_rig.Seams(), ["unread", "--as", "agent-a2"]);
        var after = await _rig.RunAsync(_rig.Seams(), ["messages", "--as", "agent-a2", "#crew"]);

        Assert.Equal([("theirs", false), ("mine", true)], ReadStates(before));
        Assert.Equal(["theirs"], Ids(unread));
        Assert.Equal([("theirs", true), ("mine", true)], ReadStates(after));
    }

    private static IEnumerable<(string Id, bool Read)> ReadStates(ReadResult run) =>
        run.Stdout.Split('\n', StringSplitOptions.RemoveEmptyEntries)
            .Select(static line => JsonDocument.Parse(line).RootElement)
            .Select(static row => (row.GetProperty("id").GetString()!, row.GetProperty("read").GetBoolean()));

    [Fact]
    public async Task Messages_AnyView_ChangesNoRow()
    {
        SeedRoom();
        AddRoomOut("room-out", PhoneDbHarness.Start - 10, "agent-a1");
        _rig.Db.AddMessage(new MessageWrite("phi", "in", PhoneDbHarness.Start - 9, Bob, Bob, "[PHI: not stored]", 0, Phi: true));
        var before = ReadFixtureReplayTests.Tables(_rig);

        var all = await _rig.RunAsync(_rig.Seams(), ["messages"]);
        var view = await _rig.RunAsync(_rig.Seams(), ["messages", "--as", "agent-a2", "#crew"]);

        Assert.Contains("[PHI: not stored]", all.Stdout, StringComparison.Ordinal);
        Assert.Equal(["room-out"], Ids(view));
        Assert.Equal(before, ReadFixtureReplayTests.Tables(_rig));
    }

    [Fact]
    public async Task Messages_EqualTimestamps_PrintInInsertOrder()
    {
        SeedRoom();
        foreach (var id in new[] { "z", "m", "a" })
            _rig.Db.AddMessage(new MessageWrite(id, "in", PhoneDbHarness.Start - 10, Bob, Bob, id, 0));

        var result = await _rig.RunAsync(_rig.Seams(), ["messages"]);

        Assert.Equal(["z", "m", "a"], Ids(result));
    }

    [Theory]
    [InlineData("messages")]
    [InlineData("unread")]
    public async Task Run_NoPhoneDatabase_IsNotNativeAndCreatesNothing(string verb)
    {
        var path = Path.Combine(_rig.Paths.PhoneRoot, "phone.db");
        _rig.Db.Dispose();
        foreach (var file in Directory.GetFiles(_rig.Paths.PhoneRoot, "phone.db*"))
            File.Delete(file);

        var result = await _rig.RunAsync(_rig.Seams(), [verb]);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
        Assert.False(File.Exists(path));
    }

    [Theory]
    [InlineData("messages", "-n", "1e300")]
    public async Task Run_CountBeyondASafeInteger_IsNotNativeAndWritesNothing(params string[] argv)
    {
        var result = await _rig.RunAsync(_rig.Seams(), argv);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
        Assert.Equal("", result.Stdout + result.Stderr);
    }

    [Theory]
    [InlineData("unread")]
    [InlineData("watch")]
    public async Task Run_FileKeyWithAnUnreadableNsec_IsNotNativeAndMarksNothing(string verb)
    {
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("m1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        PhoneDbHarness.Seed(_rig.Db, "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ('bad', 'nsec1bogus', 0, 0)");
        var before = ReadFixtureReplayTests.Tables(_rig);

        var result = await _rig.RunAsync(_rig.Seams(), [verb]);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
        Assert.Equal("", result.Stdout + result.Stderr);
        Assert.Equal(before, ReadFixtureReplayTests.Tables(_rig));
    }

    [Fact]
    public async Task Watch_ListenerStoresARow_PrintsItWithNoPollTick()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        SeedRoom();
        var waiting = new TaskCompletionSource();
        var seams = new ReadSeams
        {
            Time = _rig.Time,
            Listen = true,
            Sleep = (_, ct) =>
            {
                waiting.TrySetResult();
                return Task.Delay(Timeout.Infinite, ct);
            },
        };
        await using var server = LocalServer.Start(
            new LocalServerOptions
            {
                PhoneRoot = _rig.Paths.PhoneRoot,
                Db = _rig.Db,
                Pool = new FakePool(),
                OwnRelays = () => [],
                Time = TimeProvider.System,
                Log = static _ => { },
            }
        )!;
        var watch = _rig.RunAsync(seams, ["watch", "--until-message", "--for", "60"]);
        await waiting.Task.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        for (var n = 0; !watch.IsCompleted && n < 200; n++)
        {
            _rig.Db.AddMessage(new MessageWrite($"stored-{n}", "in", PhoneDbHarness.Start, Bob, Bob, "hi", 0));
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
        var result = await watch.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.StartsWith("stored-", Ids(result)[0], StringComparison.Ordinal);
        Assert.Equal(0, result.Exit);
        Assert.Equal(PhoneDbHarness.Start, _rig.Time.Seconds);
    }

    [Fact]
    public async Task Watch_AnotherProcessInsertsWhileAListenerRuns_PrintsAtTheNextTick()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        SeedRoom();
        using var other = _rig.OtherConnection();
        await using var server = LocalServer.Start(
            new LocalServerOptions
            {
                PhoneRoot = _rig.Paths.PhoneRoot,
                Db = _rig.Db,
                Pool = new FakePool(),
                OwnRelays = () => [],
                Time = TimeProvider.System,
                Log = static _ => { },
            }
        )!;
        var inserted = false;
        var seams = _rig.Seams(
            elapsed =>
            {
                if (inserted)
                    return;
                inserted = true;
                other.AddMessage(new MessageWrite("elsewhere", "in", PhoneDbHarness.Start, Bob, Bob, "hi", 0));
            },
            listen: true
        );

        var result = await _rig.RunAsync(seams, ["watch", "--until-message", "--for", "60"]);

        Assert.Equal(["elsewhere"], Ids(result));
        Assert.Equal(WatchLoop.TickMs, _rig.ClockMs);
    }

    [Fact]
    public async Task Watch_ListenerNeverAcknowledgesTheSubscription_PrintsTheBacklogWithoutWaitingForIt()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix sockets");
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("backlog", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        await using var acceptor = LocalEndpoint.Open(_rig.Paths.PhoneRoot, static _ => { })!;
        var cancel = TestContext.Current.CancellationToken;
        _ = Task.Run(
            async () =>
            {
                await using var connection = new LocalConnection(await acceptor.AcceptAsync(cancel));
                if (await connection.ReadAsync(cancel) is not { } hello)
                    return;
                await connection.WriteAsync(
                    FrameFlags.Response,
                    hello.Header.RequestId,
                    LocalJson.Write(new LocalReply { Op = LocalProtocol.HelloOp, Ok = true, Protocol = LocalProtocol.Version }),
                    cancel
                );
                await Task.Delay(Timeout.Infinite, cancel);
            },
            cancel
        );
        var seams = new ReadSeams { Time = _rig.Time, Sleep = (_, _) => Task.CompletedTask, Listen = true };
        var clock = Stopwatch.StartNew();

        var result = await _rig.RunAsync(seams, ["watch", "--until-message", "--for", "60"]).WaitAsync(TimeSpan.FromSeconds(15), cancel);

        Assert.Equal(["backlog"], Ids(result));
        Assert.True(clock.ElapsedMilliseconds < 900, $"watch waited {clock.ElapsedMilliseconds} ms for the listener");
    }

    [Fact]
    public async Task Watch_SelfNameChangesWhileWatching_LabelsTheNextBatchWithTheNewName()
    {
        SeedRoom();
        var secret = new byte[32];
        Array.Fill(secret, (byte)0x11);
        var mine = Nip19.EncodeNpub(Schnorr.GetPublicKey(secret));
        PhoneDbHarness.Seed(
            _rig.Db,
            "INSERT INTO keys (id, nsec, in_store, created_at) VALUES ('me', $nsec, 0, 0)",
            ("$nsec", Nip19.EncodeNsec(secret))
        );
        _rig.Db.SetJson("number", """{"secret":"s","as":"old"}""");
        using var other = _rig.OtherConnection();
        var seams = _rig.Seams(
            _ =>
            {
                other.SetJson("number", """{"secret":"s","as":"fresh"}""");
                other.AddMessage(new MessageWrite("room-in", "in", PhoneDbHarness.Start, mine, Room, "hi", 0, ThreadId: Room));
            }
        );

        var result = await _rig.RunAsync(seams, ["watch", "--until-message", "--for", "60"]);

        Assert.Contains("\"handle\":\"+fresh\"", result.Stdout, StringComparison.Ordinal);
    }

    private sealed class BrokenPipe(Stream inner, int allowed, Action? onBreak = null, Action? onWrite = null) : Stream
    {
        private int _writes;

        public override bool CanRead => false;

        public override bool CanSeek => false;

        public override bool CanWrite => true;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override void Flush() => inner.Flush();

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count)
        {
            if (_writes++ >= allowed)
            {
                onBreak?.Invoke();
                throw new IOException("Broken pipe");
            }
            onWrite?.Invoke();
            inner.Write(buffer, offset, count);
        }
    }

    private sealed class StuckPipe(Stream inner, ManualResetEventSlim gate) : Stream
    {
        public override bool CanRead => false;

        public override bool CanSeek => false;

        public override bool CanWrite => true;

        public override long Length => throw new NotSupportedException();

        public override long Position
        {
            get => throw new NotSupportedException();
            set => throw new NotSupportedException();
        }

        public override void Flush() => inner.Flush();

        public override int Read(byte[] buffer, int offset, int count) => throw new NotSupportedException();

        public override long Seek(long offset, SeekOrigin origin) => throw new NotSupportedException();

        public override void SetLength(long value) => throw new NotSupportedException();

        public override void Write(byte[] buffer, int offset, int count) => gate.Wait();
    }

    private void AddIn(string id, long ts) => _rig.Db.AddMessage(new MessageWrite(id, "in", ts, Bob, Bob, id, 0));

    [Fact]
    public async Task Unread_StdoutClosed_LeavesEveryRowUnreadAndExitsOne()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 20);
        AddIn("m2", PhoneDbHarness.Start - 10);
        var before = ReadFixtureReplayTests.Tables(_rig);

        var broken = await _rig.RunAsync(_rig.Seams(), ["unread"], null, static s => new BrokenPipe(s, 0));
        var kept = ReadFixtureReplayTests.Tables(_rig);
        var again = await _rig.RunAsync(_rig.Seams(), ["unread"]);

        Assert.Equal(1, broken.Exit);
        Assert.Equal(before, kept);
        Assert.Equal(["m1", "m2"], Ids(again));
    }

    [Fact]
    public async Task Unread_StdoutClosedAfterOneRow_KeepsOnlyThePrintedRowRead()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 20);
        AddIn("m2", PhoneDbHarness.Start - 10);

        var broken = await _rig.RunAsync(_rig.Seams(), ["unread"], null, static s => new BrokenPipe(s, 1));
        var again = await _rig.RunAsync(_rig.Seams(), ["unread"]);

        Assert.Equal(1, broken.Exit);
        Assert.Equal(["m1"], Ids(broken));
        Assert.Equal(["m2"], Ids(again));
    }

    [Fact]
    public async Task Unread_StdoutStopsDraining_GivesTheRowsBackAndExitsOne()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 20);
        AddIn("m2", PhoneDbHarness.Start - 10);
        using var gate = new ManualResetEventSlim();

        try
        {
            var stuck = await _rig.RunAsync(_rig.Seams() with { PrintWait = TimeSpan.FromMilliseconds(50) }, ["unread"], null, s => new StuckPipe(s, gate));
            Assert.Equal(1, stuck.Exit);
        }
        finally
        {
            gate.Set();
        }

        var again = await _rig.RunAsync(_rig.Seams(), ["unread"]);
        Assert.Equal(["m1", "m2"], Ids(again));
    }

    [Fact]
    public async Task Unread_StdoutStopsDrainingAtTheWaitingLine_ExitsOne()
    {
        _rig.Db.AddMessage(new MessageWrite("k1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "k1", 0, Ext: "kit"));
        using var gate = new ManualResetEventSlim();

        try
        {
            var run = Task.Run(() => _rig.RunAsync(_rig.Seams() with { PrintWait = TimeSpan.FromMilliseconds(50) }, ["unread"], null, s => new StuckPipe(s, gate)));
            var stuck = await run.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            Assert.Equal(1, stuck.Exit);
        }
        finally
        {
            gate.Set();
        }
    }

    [Fact]
    public async Task Unread_StdoutClosedForAnAgent_RemovesTheExtReadsItSet()
    {
        SeedRoom();
        AddRoomOut("room-out", PhoneDbHarness.Start - 10, "agent-a1");
        AddIn("m1", PhoneDbHarness.Start - 20);

        var broken = await _rig.RunAsync(_rig.Seams(), ["unread", "--as", "agent-a2"], null, static s => new BrokenPipe(s, 1));
        var again = await _rig.RunAsync(_rig.Seams(), ["unread", "--as", "agent-a2"]);

        Assert.Equal(1, broken.Exit);
        Assert.Equal(["room-out"], Ids(again));
        Assert.Equal([("m1", "agent-a2"), ("room-out", "agent-a2")], ExtReads());
    }

    [Fact]
    public async Task Watch_StdoutClosed_LeavesTheRowUnreadAndExitsOne()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);

        var broken = await _rig.RunAsync(_rig.Seams(), ["watch", "--for", "1"], null, static s => new BrokenPipe(s, 0));
        var again = await _rig.RunAsync(_rig.Seams(), ["unread"]);

        Assert.Equal(1, broken.Exit);
        Assert.Equal(["m1"], Ids(again));
    }

    [Theory]
    [InlineData("unread")]
    [InlineData("watch")]
    public async Task Run_StdoutClosedAndTheMarksCannotGoBack_ExitsOneAndSaysHowManyMessagesAreLost(string verb)
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 20);
        AddIn("m2", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        var seams = _rig.Seams() with { ReleaseWait = TimeSpan.FromMilliseconds(50) };

        var broken = await _rig.RunAsync(
            seams,
            [verb],
            null,
            s => new BrokenPipe(s, 1, () => PhoneDbHarness.Seed(other, "BEGIN IMMEDIATE"))
        );

        PhoneDbHarness.Seed(other, "ROLLBACK");
        Assert.Equal(1, broken.Exit);
        Assert.Equal(["m1"], Ids(broken));
        Assert.StartsWith(
            "dg agent: cannot write to stdout; 1 not printed and could not be marked unread again: ",
            broken.Stderr,
            StringComparison.Ordinal
        );
    }

    [Theory]
    [InlineData("unread")]
    [InlineData("watch")]
    public async Task Run_StdoutClosedWhileAWriterHoldsTheLockForAMoment_LeavesTheRowUnread(string verb)
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        var unlock = Task.CompletedTask;

        var broken = await _rig.RunAsync(
            _rig.Seams(),
            [verb],
            null,
            s => new BrokenPipe(
                s,
                0,
                () =>
                {
                    PhoneDbHarness.Seed(other, "BEGIN IMMEDIATE");
                    unlock = Task.Run(async () =>
                    {
                        await Task.Delay(300, TestContext.Current.CancellationToken);
                        PhoneDbHarness.Seed(other, "ROLLBACK");
                    });
                }
            )
        );

        await unlock;
        Assert.Equal(1, broken.Exit);
        Assert.Equal(["m1"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Fact]
    public async Task Messages_StdoutClosedAfterOneRow_HasWrittenOnlyThatRow()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 20);
        AddIn("m2", PhoneDbHarness.Start - 10);

        var broken = await _rig.RunAsync(_rig.Seams(), ["messages"], null, static s => new BrokenPipe(s, 1));

        Assert.Equal(1, broken.Exit);
        Assert.Equal(["m1"], Ids(broken));
    }

    [Fact]
    public async Task Messages_StdoutClosed_ExitsOneWithoutAStackTrace()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);

        var broken = await _rig.RunAsync(_rig.Seams(), ["messages"], null, static s => new BrokenPipe(s, 0));

        Assert.Equal(1, broken.Exit);
        Assert.StartsWith("dg agent: ", broken.Stderr, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("unread")]
    [InlineData("messages")]
    [InlineData("watch")]
    public async Task Run_ADatabaseErrorOtherThanBusy_ExitsOneWithAMessageAndCleanStdout(string verb)
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        PhoneDbHarness.Seed(_rig.Db, "ALTER TABLE ext_reads RENAME TO ext_reads_gone");

        var result = await _rig.RunAsync(_rig.Seams(), [verb, "--as", "agent-a2", .. verb == "watch" ? ["--for", "1"] : Array.Empty<string>()]);

        Assert.Equal(1, result.Exit);
        Assert.Equal("", result.Stdout);
        Assert.StartsWith("dg agent: ", result.Stderr, StringComparison.Ordinal);
    }

    private ReadSeams LockedAfterOpen(ReadSeams seams, PhoneDb other, Action? onLocked = null)
    {
        LiveListener(ReadRig.Version, PidFile.Fingerprint([new KeyPub("default", "aa11")]));
        return new ReadSeams
        {
            Time = seams.Time,
            Sleep = seams.Sleep,
            Random = seams.Random,
            Listen = false,
            Keys = (_, _) =>
            {
                PhoneDbHarness.Seed(other, "BEGIN IMMEDIATE");
                onLocked?.Invoke();
                return new FixedKeys(new KeyEntry("default", "aa11", new byte[32]));
            },
        };
    }

    [Fact]
    public async Task Unread_WriterHoldsTheLock_ExitsOneWithAMessage()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();

        var result = await _rig.RunAsync(LockedAfterOpen(_rig.Seams(), other), ["unread"]);

        PhoneDbHarness.Seed(other, "ROLLBACK");
        Assert.Equal(1, result.Exit);
        Assert.Equal("", result.Stdout);
        Assert.StartsWith("dg agent: ", result.Stderr, StringComparison.Ordinal);
        Assert.Equal(["m1"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Fact]
    public async Task Watch_WriterHoldsTheLockForATick_SkipsItAndPrintsAtTheNext()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        var locked = LockedAfterOpen(_rig.Seams(_ => PhoneDbHarness.Seed(other, "ROLLBACK")), other);

        var result = await _rig.RunAsync(locked, ["watch", "--until-message", "--for", "60"]);

        Assert.Equal(0, result.Exit);
        Assert.Equal(["m1"], Ids(result));
        Assert.Equal(WatchLoop.TickMs, _rig.ClockMs);
    }

    [Fact]
    public async Task Watch_NewMessageArrivesDuringTheKeyCheck_IsNotBacklog()
    {
        SeedRoom();
        AddIn("old", PhoneDbHarness.Start - 10);
        LiveListener(ReadRig.Version, PidFile.Fingerprint([new KeyPub("default", "aa11")]));
        var seams = _rig.Seams();
        var arriving = new ReadSeams
        {
            Time = seams.Time,
            Sleep = seams.Sleep,
            Random = seams.Random,
            Listen = false,
            Keys = (_, _) =>
            {
                AddIn("reply", PhoneDbHarness.Start);
                return new FixedKeys(new KeyEntry("default", "aa11", new byte[32]));
            },
        };

        var result = await _rig.RunAsync(arriving, ["watch", "--new", "--until-message", "--for", "3"]);

        Assert.Equal(["reply"], Ids(result));
        Assert.Equal(["old"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    private sealed class SteppedTime(TimeProvider wall) : TimeProvider
    {
        private long _ticks;

        public override long TimestampFrequency => TimeSpan.TicksPerSecond;

        public Action? AfterRead { get; set; }

        public override long GetTimestamp()
        {
            var now = Interlocked.Read(ref _ticks);
            AfterRead?.Invoke();
            return now;
        }

        public override DateTimeOffset GetUtcNow() => wall.GetUtcNow();

        public void Step(TimeSpan by) => Interlocked.Add(ref _ticks, by.Ticks);
    }

    [Fact]
    public async Task Watch_SlowReaderOutlastsTheBound_EndsAndLeavesTheUnprintedRowUnread()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 30);
        AddIn("m2", PhoneDbHarness.Start - 20);
        AddIn("m3", PhoneDbHarness.Start - 10);
        SteppedTime time = new(_rig.Time);
        var seams = _rig.Seams() with { Time = time };

        var slow = await _rig.RunAsync(
            seams,
            ["watch", "--for", "1"],
            null,
            s => new BrokenPipe(s, int.MaxValue, onWrite: () => time.Step(TimeSpan.FromSeconds(4)))
        );

        Assert.Equal(0, slow.Exit);
        Assert.Equal(["m1", "m2"], Ids(slow));
        Assert.Equal(["m3"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Fact]
    public async Task Watch_MessageArrivesDuringASlowPrint_GetsNoNewOutputTime()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 30);
        SteppedTime time = new(_rig.Time);

        var slow = await _rig.RunAsync(
            _rig.Seams() with { Time = time },
            ["watch", "--for", "1"],
            null,
            s => new BrokenPipe(
                s,
                int.MaxValue,
                onWrite: () =>
                {
                    time.Step(TimeSpan.FromSeconds(6));
                    AddIn("late", PhoneDbHarness.Start - 10);
                }
            )
        );

        Assert.Equal(0, slow.Exit);
        Assert.Equal(["m1"], Ids(slow));
        Assert.Equal(["late"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Fact]
    public async Task Watch_BoundIsHuge_StillPrintsTheBacklog()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);

        var result = await _rig.RunAsync(_rig.Seams(), ["watch", "--until-message", "--for", "1e12"]);

        Assert.Equal(0, result.Exit);
        Assert.Equal(["m1"], Ids(result));
    }

    [Fact]
    public async Task Watch_WriterReleasesTheLockWithinATick_CountsTheWaitTowardTheBound()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        SteppedTime time = new(_rig.Time);
        var reads = 0;
        var seams = LockedAfterOpen(
            _rig.Seams() with { Time = time },
            other,
            () => time.AfterRead = () =>
            {
                if (++reads != 2)
                    return;
                time.Step(TimeSpan.FromMilliseconds(200));
                PhoneDbHarness.Seed(other, "ROLLBACK");
            }
        );

        var result = await _rig.RunAsync(seams, ["watch", "--for", "1"]);

        Assert.Equal(["m1"], Ids(result));
        Assert.Equal(800, _rig.ClockMs);
    }

    [Fact]
    public async Task Watch_WriterHoldsTheLockForAWholeWait_CountsTheWaitTowardTheBound()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        var held = true;
        var rig = _rig.Seams(_ =>
        {
            if (held)
                PhoneDbHarness.Seed(other, "ROLLBACK");
            held = false;
        });

        var result = await _rig.RunAsync(LockedAfterOpen(rig, other), ["watch", "--for", "3"]);

        Assert.Equal(["m1"], Ids(result));
        Assert.True(_rig.ClockMs < 2_900, $"watch --for 3 slept for {_rig.ClockMs} ms after a wait for the lock");
    }

    [Fact]
    public async Task Watch_WriterHoldsTheLockUntilTheEnd_EndsAtTheBoundAndLeavesTheRowUnread()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        var clock = Stopwatch.StartNew();

        var result = await _rig.RunAsync(LockedAfterOpen(_rig.Seams(), other), ["watch", "--for", "1"]);

        var elapsed = clock.ElapsedMilliseconds;
        PhoneDbHarness.Seed(other, "ROLLBACK");
        Assert.Equal(0, result.Exit);
        Assert.Equal("", result.Stdout + result.Stderr);
        Assert.True(elapsed < 4_000, $"watch --for 1 ran for {elapsed} ms");
        Assert.Equal(["m1"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Fact]
    public async Task Watch_WriterHoldsTheLockBeforeTheStart_EndsAtTheBoundAndLeavesTheRowUnread()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        PhoneDbHarness.Seed(other, "BEGIN IMMEDIATE");
        var clock = Stopwatch.StartNew();

        var result = await _rig.RunAsync(_rig.Seams(), ["watch", "--for", "1"]);

        var elapsed = clock.ElapsedMilliseconds;
        PhoneDbHarness.Seed(other, "ROLLBACK");
        Assert.Equal(0, result.Exit);
        Assert.Equal("", result.Stdout + result.Stderr);
        Assert.True(elapsed < 4_000, $"watch --for 1 ran for {elapsed} ms");
        Assert.Equal(["m1"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Fact]
    public async Task Watch_WriterHoldsTheLockAtTheStart_RemovesExpiredRowsBeforeTheFirstPrint()
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        using var other = _rig.OtherConnection();
        PhoneDbHarness.Seed(
            _rig.Db,
            "INSERT INTO messages (id, direction, ts, sender, contact, text, phi, received_at) VALUES ('phi', 'in', $ts, 'npub1bob', 'npub1bob', 'expired', 1, $old)",
            ("$ts", PhoneDbHarness.Start - 20),
            ("$old", PhoneDbHarness.Start - PhoneDb.PhiTtlSeconds - 10)
        );
        PhoneDbHarness.Seed(other, "BEGIN IMMEDIATE");
        var seams = _rig.Seams(elapsed =>
        {
            if (elapsed == WatchLoop.TickMs)
                PhoneDbHarness.Seed(other, "ROLLBACK");
        });

        var result = await _rig.RunAsync(seams, ["watch", "--until-message", "--for", "60"]);

        Assert.Equal(0, result.Exit);
        Assert.Equal(["m1"], Ids(result));
        Assert.Equal(WatchLoop.TickMs, _rig.ClockMs);
    }

    [Theory]
    [InlineData("unread", "UPDATE settings SET value = '{' WHERE key = 'number'")]
    [InlineData("messages", "UPDATE settings SET value = '{' WHERE key = 'number'")]
    [InlineData("watch", "UPDATE settings SET value = '{' WHERE key = 'number'")]
    [InlineData("unread", "UPDATE contacts SET relays = '{'")]
    [InlineData("messages", "UPDATE contacts SET relays = '{'")]
    [InlineData("watch", "UPDATE contacts SET relays = '{'")]
    [InlineData("unread", "UPDATE contacts SET relays = '5'")]
    [InlineData("messages", "UPDATE contacts SET relays = '5'")]
    [InlineData("watch", "UPDATE contacts SET relays = '5'")]
    public async Task Run_StoredJsonIsBroken_ExitsOneWithAMessageAndMarksNothing(string verb, string sql)
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        _rig.Db.SetJson("number", """{"secret":"s","as":"me"}""");
        PhoneDbHarness.Seed(_rig.Db, sql);

        var result = await _rig.RunAsync(_rig.Seams(), [verb]);

        Assert.Equal(1, result.Exit);
        Assert.Equal("", result.Stdout);
        Assert.StartsWith("dg agent: ", result.Stderr, StringComparison.Ordinal);
        Assert.Equal(["m1"], _rig.Db.UnreadFor(null).Select(static row => row.Id));
    }

    [Theory]
    [InlineData("5")]
    [InlineData("null")]
    [InlineData("[]")]
    public async Task Unread_NumberSettingIsNotAnObject_PrintsWithTheFallbackName(string json)
    {
        SeedRoom();
        AddIn("m1", PhoneDbHarness.Start - 10);
        _rig.Db.SetJson("number", json);

        var result = await _rig.RunAsync(_rig.Seams(), ["unread"]);

        Assert.Equal(0, result.Exit);
        Assert.Equal(["m1"], Ids(result));
    }

    [Fact]
    public async Task Watch_RoomRowOfAnotherAgent_PrintsButDoesNotEndUntilMessage()
    {
        SeedRoom();
        AddRoomOut("room-out", PhoneDbHarness.Start - 10, "agent-a1");
        using var other = _rig.OtherConnection();
        var seams = _rig.Seams(
            elapsed =>
            {
                if (elapsed == 500)
                    other.AddMessage(new MessageWrite("reply", "in", PhoneDbHarness.Start, Bob, Bob, "hi", 0));
            }
        );

        var result = await _rig.RunAsync(seams, ["watch", "--as", "agent-a2", "--until-message", "--for", "60"]);

        Assert.Equal(["room-out", "reply"], Ids(result));
        Assert.Equal(500, _rig.ClockMs);
    }

    [Fact]
    public async Task Watch_NoListener_RunsThePlainLoop()
    {
        var result = await _rig.RunAsync(new ReadSeams { Time = _rig.Time, Sleep = (_, _) => Task.CompletedTask, Listen = true }, ["watch", "--for", "0.0001"]);

        Assert.Equal(0, result.Exit);
        Assert.Equal("", result.Stdout);
    }

    private sealed class FixedKeys(params KeyEntry[] keys) : IKeySource
    {
        public ValueTask<LoadedKey?> LoadAsync(string id, CancellationToken cancellationToken) => ValueTask.FromResult<LoadedKey?>(null);

        public ValueTask<LoadedKeys> LoadAllAsync(CancellationToken cancellationToken) => ValueTask.FromResult(new LoadedKeys(keys, []));

        public ValueTask<LoadedKey?> LoadNumberKeyAsync(CancellationToken cancellationToken) => ValueTask.FromResult<LoadedKey?>(null);
    }

    private void LiveListener(string? version, string? keys)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the listener is a POSIX shell");
        _other = Process.Start(new ProcessStartInfo("sh", ["-c", "sleep 300; true", "phone", "listen"]))!;
        File.WriteAllText(
            PidFile.PathIn(_rig.Paths),
            $$"""{"pid":{{_other.Id}}{{(version is null ? "" : $",\"version\":\"{version}\"")}}{{(keys is null ? "" : $",\"keys\":\"{keys}\"")}}}"""
        );
    }

    private ReadSeams WithKeys(ReadSeams seams) =>
        new()
        {
            Time = seams.Time,
            Sleep = seams.Sleep,
            Random = seams.Random,
            Listen = false,
            Keys = static (_, _) => new FixedKeys(new KeyEntry("default", "aa11", new byte[32])),
        };

    [Theory]
    [InlineData("unread")]
    [InlineData("watch")]
    public async Task Run_LiveListenerOfAnotherVersion_IsNotNativeAndMarksNothing(string verb)
    {
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("m1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        LiveListener("0.0.1", PidFile.Fingerprint([new KeyPub("default", "aa11")]));
        var before = ReadFixtureReplayTests.Tables(_rig);

        var result = await _rig.RunAsync(WithKeys(_rig.Seams()), [verb]);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
        Assert.Equal("", result.Stdout + result.Stderr);
        Assert.Equal(before, ReadFixtureReplayTests.Tables(_rig));
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Watch_StaleListener_HandsTheNewBacklogToTheFallbackOnlyWithNew(bool onlyNew)
    {
        SeedRoom();
        for (var n = 0; n < 1200; n++)
            _rig.Db.AddMessage(new MessageWrite($"m{n}", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        LiveListener("0.0.1", PidFile.Fingerprint([new KeyPub("default", "aa11")]));
        var unrelated = Path.Join(_rig.Paths.PhoneRoot, "watch-cutoff-backup");
        File.WriteAllText(unrelated, "keep");
        File.SetLastWriteTimeUtc(unrelated, DateTime.UnixEpoch);
        var staleHandoff = Path.Join(_rig.Paths.PhoneRoot, $"watch-cutoff-{new string('a', 32)}");
        File.WriteAllText(staleHandoff, "old");
        File.SetLastWriteTimeUtc(staleHandoff, DateTime.UnixEpoch);
        CoreHandoff.Begin();

        var result = await _rig.RunAsync(WithKeys(_rig.Seams()), onlyNew ? ["watch", "--new"] : ["watch"]);
        Assert.True(File.Exists(unrelated));
        Assert.Equal(!onlyNew, File.Exists(staleHandoff));

        Assert.Equal(ExitCodes.NotNative, result.Exit);
        var handed = CoreHandoff.Pending.ToList();
        if (!onlyNew)
        {
            Assert.Empty(handed);
            return;
        }
        var offer = Assert.Single(handed);
        Assert.Equal(WatchCommand.WatchCutoffEnv, offer.Key);
        Assert.StartsWith("v2:", offer.Value);
        var file = Directory.GetFiles(_rig.Paths.PhoneRoot, $"watch-cutoff-{offer.Value[3..]}").Single();
        Assert.Equal(
            Enumerable.Range(0, 1200).Select(static n => $"m{n}").Order(StringComparer.Ordinal),
            File.ReadAllLines(file).Order(StringComparer.Ordinal)
        );
    }

    [Fact]
    public async Task Watch_StaleListener_HandsOverAnIdOfAnyTextAndFailsOnOneWithALineBreak()
    {
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("legacy id/1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        LiveListener("0.0.1", PidFile.Fingerprint([new KeyPub("default", "aa11")]));
        CoreHandoff.Begin();

        var handed = await _rig.RunAsync(WithKeys(_rig.Seams()), ["watch", "--new"]);

        Assert.Equal(ExitCodes.NotNative, handed.Exit);
        Assert.Single(CoreHandoff.Pending);

        _rig.Db.AddMessage(new MessageWrite("two\nlines", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        CoreHandoff.Begin();

        var refused = await _rig.RunAsync(WithKeys(_rig.Seams()), ["watch", "--new"]);

        Assert.Equal(1, refused.Exit);
        Assert.Empty(CoreHandoff.Pending);
    }

    [Fact]
    public async Task Watch_StaleListenerAndNoHandoffFile_FailsInsteadOfRestartingTheCutoff()
    {
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("m1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        LiveListener("0.0.1", PidFile.Fingerprint([new KeyPub("default", "aa11")]));
        var token = new string('b', 32);
        Directory.CreateDirectory(Path.Join(_rig.Paths.PhoneRoot, $"watch-cutoff-{token}"));
        CoreHandoff.Begin();

        var result = await _rig.RunAsync(WithKeys(_rig.Seams()) with { HandoffToken = () => token }, ["watch", "--new"]);

        Assert.Equal(1, result.Exit);
        Assert.Empty(CoreHandoff.Pending);
    }

    [Fact]
    public async Task Unread_LiveListenerWithOtherKeys_IsNotNative()
    {
        LiveListener(ReadRig.Version, PidFile.Fingerprint([new KeyPub("default", "bb22")]));

        var result = await _rig.RunAsync(WithKeys(_rig.Seams()), ["unread"]);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
    }

    [Fact]
    public async Task Unread_LiveListenerOfTheSameVersionAndKeys_RunsNative()
    {
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("m1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        LiveListener(ReadRig.Version, PidFile.Fingerprint([new KeyPub("default", "aa11")]));

        var result = await _rig.RunAsync(WithKeys(_rig.Seams()), ["unread"]);

        Assert.Equal(["m1"], Ids(result));
    }

    [Fact]
    public async Task Unread_LiveListenerWhoseKeysCannotBeRead_IsNotNative()
    {
        LiveListener(ReadRig.Version, null);

        var result = await _rig.RunAsync(_rig.Seams(), ["unread"]);

        Assert.Equal(ExitCodes.NotNative, result.Exit);
    }

    [Fact]
    public async Task Messages_LiveListenerOfAnotherVersion_StillReads()
    {
        SeedRoom();
        _rig.Db.AddMessage(new MessageWrite("m1", "in", PhoneDbHarness.Start - 10, Bob, Bob, "hi", 0));
        LiveListener("0.0.1", null);

        var result = await _rig.RunAsync(_rig.Seams(), ["messages"]);

        Assert.Equal(["m1"], Ids(result));
    }
}
