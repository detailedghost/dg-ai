using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Receive;

public sealed class PresenceTests : IDisposable
{
    private const long Start = ReceiveRig.Start;
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private static string[] Ack => [NostrTags.Ack, "1"];

    private NostrEvent Receipt(Person from, long at, params string[] ids) =>
        Wraps.Control(
            from,
            _rig.Me.Pub,
            NostrKinds.Receipt,
            at,
            [.. ids.Select(id => new[] { "e", id })]
        );

    private void SeedOutgoing(string id, Person to) =>
        _rig.Db.AddMessage(new MessageWrite(id, "out", Start, _rig.Me.Npub, to.Npub, "hi", 0));

    private static string Hex(char c) => new(c, 64);

    [Fact]
    public async Task Stored_DirectMessageFromAContact_SendsOneReceiptWrapNamingTheMessage()
    {
        var alice = _rig.Befriend("a");
        var wrap = Wraps.Chat(alice, _rig.Me.Pub, "hi", Start);

        _rig.Live(wrap);
        await _rig.SettleAsync();

        var (receiptWrap, rumor) = Assert.Single(_rig.Opened(alice, NostrKinds.Receipt));
        Assert.Equal(NostrKinds.GiftWrap, receiptWrap.Kind);
        Assert.Equal(_rig.Me.Pub, rumor.Pubkey);
        Assert.Contains(rumor.Tags, tag => tag.SequenceEqual(["e", wrap.Id!]));
    }

    [Fact]
    public async Task Stored_ThreadMessage_IsReceiptedByTheRumorIdEveryMemberStores()
    {
        var alice = _rig.Befriend("a");
        var cara = _rig.Befriend("c");
        var wrap = Wraps.Thread(
            alice,
            _rig.Me.Pub,
            "standup",
            Start,
            "ops",
            [_rig.Me.Pub, cara.Pub]
        );

        _rig.Live(wrap);
        await _rig.SettleAsync();

        var (_, rumor) = Assert.Single(_rig.Opened(alice, NostrKinds.Receipt));
        Assert.Contains(rumor.Tags, tag => tag.SequenceEqual(["e", RumorIds.Of(wrap, _rig.Keys)]));
    }

    [Fact]
    public async Task Stored_MessageFromAStranger_SendsNoReceipt()
    {
        var stranger = Person.New();

        _rig.Presence.Stored(new Message(Hex('1'), Start, stranger.Npub, "hi"));
        await _rig.SettleAsync();

        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public void Handle_ReceiptFromTheRecipient_MarksTheMessageDelivered()
    {
        var bob = _rig.Befriend("b");
        SeedOutgoing(Hex('a'), bob);

        _rig.Live(Receipt(bob, Start, Hex('a')));

        Assert.Equal(Start, _rig.DeliveredAt(Hex('a')));
    }

    [Fact]
    public void Handle_ReceiptFromAnotherContactOrAStranger_IsIgnored()
    {
        var bob = _rig.Befriend("b");
        var carol = _rig.Befriend("c");
        var stranger = Person.New();
        SeedOutgoing(Hex('a'), bob);

        _rig.Live(Receipt(carol, Start, Hex('a')));
        _rig.Live(Receipt(stranger, Start, Hex('a')));

        Assert.Null(_rig.DeliveredAt(Hex('a')));
    }

    [Fact]
    public void Handle_ReceiptDatedMoreThanFiveMinutesAway_IsIgnored()
    {
        var bob = _rig.Befriend("b");
        SeedOutgoing(Hex('a'), bob);

        _rig.Live(Receipt(bob, Start - 301, Hex('a')));
        _rig.Live(Receipt(bob, Start + 301, Hex('a')));
        Assert.Null(_rig.DeliveredAt(Hex('a')));

        _rig.Live(Receipt(bob, Start + 299, Hex('a')));
        Assert.NotNull(_rig.DeliveredAt(Hex('a')));
    }

    [Fact]
    public void Handle_ReceiptWithMoreThanThirtyTwoIds_MarksOnlyTheFirstThirtyTwo()
    {
        var bob = _rig.Befriend("b");
        List<string> ids = [];
        for (var index = 0; index < 33; index++)
        {
            var id = index.ToString("x").PadLeft(64, '0');
            ids.Add(id);
            SeedOutgoing(id, bob);
        }

        _rig.Live(Receipt(bob, Start, [.. ids]));

        Assert.Equal(32, ids.Count(id => _rig.DeliveredAt(id) is not null));
        Assert.Null(_rig.DeliveredAt(ids[32]));
    }

    [Fact]
    public async Task Handle_PingCheck_IsAnsweredOncePerRumorAndOnlyForAContact()
    {
        var alice = _rig.Befriend("a");
        var stranger = Person.New();
        var first = Wraps.Control(alice, _rig.Me.Pub, NostrKinds.Presence, Start, Ack);
        var second = Wraps.Control(alice, _rig.Me.Pub, NostrKinds.Presence, Start, Ack);

        _rig.Live(first);
        _rig.Live(second);
        _rig.Live(Wraps.Control(stranger, _rig.Me.Pub, NostrKinds.Presence, Start, Ack));
        _rig.Live(Wraps.Control(alice, _rig.Me.Pub, NostrKinds.Presence, Start + 1));
        _rig.Live(Receipt(alice, Start, Hex('f')));
        await _rig.SettleAsync();

        var (_, rumor) = Assert.Single(_rig.Opened(alice, NostrKinds.Receipt));
        Assert.Contains(rumor.Tags, tag => tag.SequenceEqual(["e", first.Id!]));
        Assert.Empty(_rig.Opened(stranger, NostrKinds.Receipt));
    }

    [Fact]
    public async Task Handle_PingChecksPastTheCap_AreAnsweredBusyThenNotAtAllWhileMessageReceiptsStayUncapped()
    {
        var alice = _rig.Befriend("a");
        List<string> ids = [];
        for (var index = 0; index < Presence.PingAnswerCap * 2 + 5; index++)
        {
            var check = Wraps.Control(
                alice,
                _rig.Me.Pub,
                NostrKinds.Presence,
                Start,
                Ack,
                ["n", index.ToString()]
            );
            ids.Add(check.Id!);
            _rig.Live(check);
        }
        var message = Wraps.Chat(alice, _rig.Me.Pub, "still here?", Start + 1);
        _rig.Live(message);
        await _rig.SettleAsync();

        List<string> plain = [];
        List<string> busy = [];
        foreach (var (_, rumor) in _rig.Opened(alice, NostrKinds.Receipt))
        {
            var named = rumor.Tags.Where(tag => tag[0] == "e").Select(tag => tag[1]);
            if (rumor.Tags.Any(tag => tag[0] == NostrTags.Busy && tag[1] == "1"))
                busy.AddRange(named);
            else
                plain.AddRange(named);
        }
        Assert.Equal([.. ids.Take(Presence.PingAnswerCap), message.Id!], plain);
        Assert.Equal(ids.Skip(Presence.PingAnswerCap).Take(Presence.BusyAnswerCap), busy);
    }

    [Fact]
    public async Task BeatAsync_WithManyContacts_CapsAtTheFanoutAndStartsTheNextBeatWhereItStopped()
    {
        List<Person> peers = [];
        for (var index = 0; index <= Presence.Fanout; index++)
            peers.Add(_rig.Befriend($"p{index}"));

        await _rig.Presence.BeatAsync();
        Assert.Equal(Presence.Fanout, _rig.Pool.Events.Count);
        await _rig.Presence.BeatAsync();

        Assert.Equal(Presence.Fanout * 2, _rig.Pool.Events.Count);
        foreach (var peer in peers)
            Assert.True(
                _rig.Pool.Events.Count(wrap =>
                    wrap.Tags.Any(tag => tag.Count > 1 && tag[0] == "p" && tag[1] == peer.Pub)
                ) >= 1
            );
    }

    [Fact]
    public async Task BeatAsync_ToAContact_SendsAnEphemeralWrapThatOpensAsAPresenceBeat()
    {
        var alice = _rig.Befriend("a");

        await _rig.Presence.BeatAsync();

        var (wrap, rumor) = Assert.Single(_rig.Opened(alice, NostrKinds.Presence));
        Assert.Equal(NostrKinds.EphemeralGiftWrap, wrap.Kind);
        Assert.DoesNotContain(rumor.Tags, tag => tag[0] == NostrTags.Ack);
        Assert.Empty(_rig.Opened(alice, NostrKinds.Receipt));
    }

    [Fact]
    public async Task BeatAsync_ContactWithRelaysOutsideTheAllowlist_NeverPublishesToNosLol()
    {
        var alice = Person.New();
        PhoneStore.AddContact(
            _rig.Db,
            new ContactRecord(
                alice.Npub,
                "a",
                ["wss://nos.lol", "wss://relay.damus.io"],
                "default",
                Start,
                "accept",
                null,
                null,
                null
            )
        );

        await _rig.Presence.BeatAsync();
        _rig.Live(Wraps.Chat(alice, _rig.Me.Pub, "hi", Start));
        await _rig.SettleAsync();

        Assert.Equal(["wss://relay.damus.io"], _rig.Pool.Published[0]);
        Assert.Contains("wss://nos.lol", _rig.Pool.Published[1]);
    }

    [Fact]
    public void Handle_ContactBeat_RecordsLastSeenAndAnnouncesTheContactOnlineOnce()
    {
        var alice = _rig.Befriend("a");

        _rig.Live(
            Wraps.Build(alice, _rig.Me.Pub, NostrKinds.Presence, "", [], Start, ephemeral: true)
        );
        _rig.Time.Seconds = Start + 1;
        _rig.Live(Wraps.Control(alice, _rig.Me.Pub, NostrKinds.Presence, Start + 1));

        Assert.Equal(Start + 1, PhoneStore.FindContactByNpub(_rig.Db, alice.Npub)!.LastSeen);
        Assert.Equal([alice.Pub], _rig.Online);
    }

    [Fact]
    public void Handle_BeatDatedAheadOfTheClock_RecordsTheLocalTimeNotTheFutureOne()
    {
        var alice = _rig.Befriend("a");

        _rig.Live(Wraps.Control(alice, _rig.Me.Pub, NostrKinds.Presence, Start + 200));

        Assert.Equal(Start, PhoneStore.FindContactByNpub(_rig.Db, alice.Npub)!.LastSeen);
    }

    [Fact]
    public void ContactNeverHeardFrom_HasNoLastSeen()
    {
        var alice = _rig.Befriend("a");

        Assert.Null(PhoneStore.FindContactByNpub(_rig.Db, alice.Npub)!.LastSeen);
    }

    [Fact]
    public async Task AdmitLive_ChatOrPingCheckInAnEphemeralWrap_IsDroppedAndNeverAnswered()
    {
        var alice = _rig.Befriend("a");
        var chat = Wraps.Chat(alice, _rig.Me.Pub, "sneaky", Start) with
        {
            Kind = NostrKinds.EphemeralGiftWrap,
        };
        var check = Wraps.Control(alice, _rig.Me.Pub, NostrKinds.Presence, Start, Ack) with
        {
            Kind = NostrKinds.EphemeralGiftWrap,
        };

        var chatVerdict = _rig.Live(chat);
        var checkVerdict = _rig.Live(check);
        await _rig.SettleAsync();

        Assert.Equal(LiveVerdict.Stranger, chatVerdict);
        Assert.Equal(LiveVerdict.Stranger, checkVerdict);
        Assert.Empty(_rig.Texts());
        Assert.Empty(_rig.Opened(alice, NostrKinds.Receipt));
    }

    [Fact]
    public async Task PresenceOff_SendsNoBeatNoReceiptAndNoPingAnswerButStillRecordsLastSeen()
    {
        using var quiet = new ReceiveRig(presenceOn: false);
        var alice = quiet.Befriend("a");

        await quiet.Presence.BeatAsync();
        quiet.Live(Wraps.Chat(alice, quiet.Me.Pub, "hello", Start));
        quiet.Live(Wraps.Control(alice, quiet.Me.Pub, NostrKinds.Presence, Start, Ack));
        await quiet.SettleAsync();

        Assert.Empty(quiet.Pool.Events);
        Assert.NotNull(PhoneStore.FindContactByNpub(quiet.Db, alice.Npub)!.LastSeen);
        Assert.Equal(["hello"], quiet.Texts());
    }

    [Fact]
    public async Task BeatAsync_PresenceTurnedOffDuringASlowPublish_StopsTheBeat()
    {
        for (var index = 0; index < 3; index++)
            _rig.Befriend($"p{index}");
        TaskCompletionSource gate = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var sent = 0;
        _rig.Pool.Ack = async (_, _) =>
        {
            if (Interlocked.Increment(ref sent) == 1)
                await gate.Task;
            return new PublishAck(true);
        };

        var beat = _rig.Presence.BeatAsync();
        while (Volatile.Read(ref sent) < 1)
            await Task.Delay(1, TestContext.Current.CancellationToken);
        _rig.Db.SetJson("presence", "false");
        gate.SetResult();
        await beat;

        Assert.Equal(1, sent);
    }

    [Fact]
    public async Task Stored_ReceiptsQueuedWhilePresenceTurnsOffDuringASlowPublish_AreDropped()
    {
        List<Person> peers = [];
        for (var index = 0; index < 3; index++)
            peers.Add(_rig.Befriend($"p{index}"));
        TaskCompletionSource gate = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var sent = 0;
        _rig.Pool.Ack = async (_, _) =>
        {
            if (Interlocked.Increment(ref sent) == 1)
                await gate.Task;
            return new PublishAck(true);
        };

        foreach (var peer in peers)
            _rig.Presence.Stored(
                new Message(Guid.NewGuid().ToString("N").PadRight(64, '0'), Start, peer.Npub, "hi")
            );
        while (Volatile.Read(ref sent) < 1)
            await Task.Delay(1, TestContext.Current.CancellationToken);
        _rig.Db.SetJson("presence", "false");
        gate.SetResult();
        await _rig.Presence.SettleAsync();

        Assert.Equal(1, sent);
    }

    [Fact]
    public async Task Stored_ManyMessagesFromOneContact_SplitsReceiptsAtThirtyTwoIdsAndKeepsOnlyTheBacklog()
    {
        var alice = _rig.Befriend("a");
        TaskCompletionSource gate = new(TaskCreationOptions.RunContinuationsAsynchronously);
        var sent = 0;
        _rig.Pool.Ack = async (_, _) =>
        {
            if (Interlocked.Increment(ref sent) == 1)
                await gate.Task;
            return new PublishAck(true);
        };
        Message Next(int index) =>
            new(index.ToString("x").PadLeft(64, '0'), Start, alice.Npub, "hi");

        _rig.Presence.Stored(Next(0));
        while (Volatile.Read(ref sent) < 1)
            await Task.Delay(1, TestContext.Current.CancellationToken);
        for (var index = 1; index <= Presence.ReceiptBacklog + 44; index++)
            _rig.Presence.Stored(Next(index));
        gate.SetResult();
        await _rig.SettleAsync();

        var receipts = _rig.Opened(alice, NostrKinds.Receipt);
        var counts = receipts.Select(item => item.Rumor.Tags.Count(tag => tag[0] == "e")).ToList();
        Assert.All(counts, count => Assert.InRange(count, 1, Presence.ReceiptIdsPerRumor));
        Assert.Equal(1 + Presence.ReceiptBacklog, counts.Sum());
        Assert.Equal(1 + Presence.ReceiptBacklog / Presence.ReceiptIdsPerRumor, counts.Count);
    }
}
