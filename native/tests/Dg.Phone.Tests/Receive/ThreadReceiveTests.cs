using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

public sealed class ThreadReceiveTests : IDisposable
{
    private const long Start = ReceiveRig.Start;
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private NostrEvent ToMe(
        Person from,
        string text,
        long at,
        string subject,
        IReadOnlyList<string> others,
        params string[][] extra
    ) => Wraps.Thread(from, _rig.Me.Pub, text, at, subject, [_rig.Me.Pub, .. others], extra);

    private List<Dictionary<string, object?>> ThreadRows() =>
        [.. _rig.Rows("messages", "ts, id").Where(row => row["thread_id"] is not null)];

    private static List<string> TextsOf(List<Dictionary<string, object?>> rows) =>
        [.. rows.Select(row => (string)row["text"]!)];

    [Fact]
    public void AdmitLive_ThreadOfContacts_StoresEachSendOnceUnderTheRumorId()
    {
        var alice = _rig.Befriend("a");
        var cara = _rig.Befriend("c");
        var first = ToMe(alice, "from-a", Start, "t", [cara.Pub]);
        var second = ToMe(cara, "from-c", Start + 2, "t", [alice.Pub]);

        _rig.Live(first);
        _rig.Live(second);
        _rig.Live(first);

        var rows = ThreadRows();
        Assert.Equal(["from-a", "from-c"], TextsOf(rows));
        Assert.Equal(RumorIds.Of(first, _rig.Keys), rows[0]["id"]);
        Assert.Equal(RumorIds.Of(second, _rig.Keys), rows[1]["id"]);
        Assert.All(rows, row => Assert.Equal("in", row["direction"]));
    }

    [Fact]
    public void Classify_ThreadRumorWithAForgedId_UsesTheIdComputedFromTheRumor()
    {
        var alice = Person.New();
        var cara = Person.New();
        IReadOnlyList<IReadOnlyList<string>> tags = [["p", _rig.Me.Pub], ["p", cara.Pub], ["subject", "t"]];
        var rumor = new NostrEvent
        {
            Id = new string('a', 64),
            Pubkey = alice.Pub,
            CreatedAt = Start,
            Kind = NostrKinds.Chat,
            Tags = tags,
            Content = "hi",
        };

        var view = ThreadRules.Classify(rumor, [_rig.Me.Pub], new Dictionary<string, GateContact>(), Start, "default", _rig.Me.Pub);

        Assert.Equal(EventId.Compute(alice.Pub, Start, NostrKinds.Chat, tags, "hi"), view!.RumorId);
    }

    [Fact]
    public void AdmitLive_ThreadMessage_CreatesOneThreadRowWithItsMembersAndHandle()
    {
        var alice = _rig.Befriend("a");
        var cara = _rig.Befriend("c");

        _rig.Live(ToMe(alice, "hello", Start, "t", [cara.Pub]));

        var roomId = ThreadRules.RoomId([alice.Npub, cara.Npub, _rig.Me.Npub]);
        var thread = _rig.Db.GetThread(roomId)!;
        Assert.Equal("admit", thread.Via);
        Assert.Equal("#t", thread.Handle);
        Assert.Equal("t", thread.Subject);
        Assert.Equal("default", thread.KeyId);
        Assert.Equal(3, _rig.Rows("thread_members").Count);
    }

    [Fact]
    public void AdmitLive_OwnCopyOfAThreadMessage_IsStoredAsOutgoing()
    {
        var cara = _rig.Befriend("c");
        var alice = _rig.Befriend("a");

        _rig.Live(Wraps.Thread(_rig.Me, _rig.Me.Pub, "from-me", Start, "t", [alice.Pub, cara.Pub]));

        var row = Assert.Single(ThreadRows());
        Assert.Equal("out", row["direction"]);
        Assert.Equal(_rig.Me.Npub, row["sender"]);
    }

    [Fact]
    public void AdmitLive_ThreadWithAStrangerMember_IsHeldAndNeverAutoJoins()
    {
        var alice = _rig.Befriend("a");
        var stranger = Person.New();
        var held = ToMe(alice, "secret-body", Start, "secret-subject", [stranger.Pub]);

        var verdict = _rig.Live(held);

        Assert.Equal(LiveVerdict.Held, verdict);
        Assert.Empty(_rig.Rows("threads"));
        Assert.Empty(ThreadRows());
        var pending = _rig.Db.PendingByRumor(RumorIds.Of(held, _rig.Keys))!;
        Assert.Equal("secret-body", pending.Text);
        Assert.Equal("1 held group", Assert.Single(_rig.Notices()));
        var line = Assert.Single(_rig.Logs, entry => entry.Contains("held group"));
        Assert.DoesNotContain("secret-body", line);
        Assert.Equal(0, _rig.Mail);
    }

    [Fact]
    public void AdmitLive_ThreadFromAStranger_IsDroppedWithNoRowAndNoNotice()
    {
        var stranger = Person.New();

        var verdict = _rig.Live(ToMe(stranger, "stranger-body", Start, "x", []));

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_rig.Rows("pending_threads"));
        Assert.Empty(_rig.Rows("threads"));
        Assert.Empty(_rig.Notices());
        var line = Assert.Single(_rig.Logs);
        Assert.Contains(stranger.Pub[..8], line);
        Assert.DoesNotContain("stranger-body", line);
    }

    [Fact]
    public void AdmitLive_SixHeldThreadsFromOneSender_KeepsTheNewestFive()
    {
        var alice = _rig.Befriend("a");
        for (var index = 0; index < 6; index++)
        {
            _rig.Time.Seconds = Start + index + 1;
            _rig.Live(
                ToMe(
                    alice,
                    $"held-body-{index}",
                    Start + index + 1,
                    $"s{index}",
                    [Person.New().Pub]
                )
            );
        }

        var pending = _rig.Db.ListPending();

        Assert.Equal(5, pending.Count);
        Assert.DoesNotContain(pending, row => row.Text == "held-body-0");
        var notice = Assert.Single(_rig.Notices());
        Assert.Equal("5 held groups", notice);
    }

    [Fact]
    public void AdmitLive_HeldRowOlderThanTheWindow_IsReplacedByThePendingCapNotKept()
    {
        var alice = _rig.Befriend("a");
        var sent = ToMe(alice, "first", Start, "one", [Person.New().Pub]);
        _rig.Live(sent);
        var keptId = RumorIds.Of(sent, _rig.Keys);
        PhoneDbHarness.Seed(
            _rig.Db,
            "UPDATE pending_threads SET received_at = $received",
            ("$received", Start - PhoneDb.MessageTtlSeconds - 10)
        );
        _rig.Time.Seconds = Start + 5;

        _rig.Live(ToMe(alice, "after-expiry", Start + 5, "later", [Person.New().Pub]));

        Assert.Null(_rig.Db.PendingByRumor(keptId));
        Assert.Equal(["after-expiry"], _rig.Db.ListPending().Select(row => row.Text).ToList());
    }

    [Fact]
    public void AdmitLive_ThreadWithMoreThanSixteenMembers_IsDroppedAsTooLarge()
    {
        var alice = _rig.Befriend("a");
        List<string> others = [];
        for (var index = 0; index < 16; index++)
            others.Add(Person.New().Pub);

        var verdict = _rig.Live(ToMe(alice, "crowd", Start, "big", others));

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_rig.Rows("threads"));
        Assert.Empty(_rig.Rows("pending_threads"));
        Assert.Contains("thread is too large", Assert.Single(_rig.Logs));
    }

    [Fact]
    public void AdmitLive_FutureDatedHoldsFillTheCap_KeepARealHeldThreadAndExpireByReceiveTime()
    {
        var ahead = Start + 10L * 365 * 24 * 60 * 60;
        List<string> futureIds = [];
        for (var sender = 0; sender < 10; sender++)
        {
            var person = _rig.Befriend($"s{sender}");
            for (var copy = 0; copy < 5; copy++)
            {
                var wrap = ToMe(
                    person,
                    $"body-f{sender}-{copy}",
                    ahead,
                    $"f{sender}-{copy}",
                    [Person.New().Pub]
                );
                futureIds.Add(RumorIds.Of(wrap, _rig.Keys));
                _rig.CatchUpAt(Start, wrap);
            }
        }

        Assert.Equal(50, _rig.Db.ListPending().Count);
        Assert.All(_rig.Db.ListPending(), row =>
            Assert.True(row.Ts == row.ReceivedAt && row.Ts < ahead)
        );

        _rig.Time.Seconds = Start + 1;
        var alice = _rig.Befriend("alice");
        var real = ToMe(alice, "body-real", Start + 1, "real", [Person.New().Pub]);
        _rig.Live(real);
        var realId = RumorIds.Of(real, _rig.Keys);

        Assert.Equal("body-real", _rig.Db.PendingByRumor(realId)!.Text);
        Assert.True(_rig.Db.ListPending().Count <= 50);

        _rig.Time.Seconds += 8 * 24 * 60 * 60;
        _rig.Db.PruneMessages();

        Assert.All(futureIds, id => Assert.Null(_rig.Db.PendingByRumor(id)));
        Assert.Null(_rig.Db.PendingByRumor(realId));
        Assert.Null(_rig.Db.ReadHeldNotice());
    }

    [Fact]
    public void AdmitLive_HeldPhiThread_IsStoredAsPhiAndExpiresADayAfterItArrives()
    {
        var alice = _rig.Befriend("alice");
        var wrap = ToMe(alice, "sensitive", Start, "ops", [Person.New().Pub], [NostrTags.Phi, "1"]);
        _rig.Live(wrap);
        var id = RumorIds.Of(wrap, _rig.Keys);

        var pending = _rig.Db.PendingByRumor(id)!;
        Assert.Equal(1, pending.Phi);
        Assert.Equal("[PHI: not stored]", pending.Text);

        _rig.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;
        _rig.Db.PruneMessages();

        Assert.Null(_rig.Db.PendingByRumor(id));
        Assert.Null(_rig.Db.ReadHeldNotice());
    }

    private NostrEvent PhiWrap(string kind)
    {
        var alice = _rig.Befriend("alice");
        var cara = _rig.Befriend("cara");
        return kind switch
        {
            "message" => Wraps.Chat(alice, _rig.Me.Pub, "sensitive", Start, [NostrTags.Phi, "1"]),
            "room" => ToMe(alice, "sensitive", Start, "ops", [cara.Pub], [NostrTags.Phi, "1"]),
            _ => ToMe(alice, "sensitive", Start, "ops", [Person.New().Pub], [NostrTags.Phi, "1"]),
        };
    }

    [Theory]
    [InlineData("message", LiveVerdict.Admitted, LiveVerdict.Rejected)]
    [InlineData("room", LiveVerdict.Admitted, LiveVerdict.Rejected)]
    [InlineData("held", LiveVerdict.Held, LiveVerdict.Stranger)]
    public void AdmitLive_PhiReplayedAfterItsRowExpired_IsNotCountedAsKept(
        string kind,
        LiveVerdict kept,
        LiveVerdict expired
    )
    {
        var wrap = PhiWrap(kind);
        Assert.Equal(kept, _rig.Live(wrap));
        Assert.Equal(kept, _rig.Live(wrap));

        _rig.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        Assert.Equal(expired, _rig.Live(wrap));
    }

    [Theory]
    [InlineData("message")]
    [InlineData("room")]
    public void AdmitLive_PhiRewrappedAfterItsRowExpired_IsRejectedAndNotAcknowledgedAsKept(string kind)
    {
        var alice = _rig.Befriend("alice");
        var cara = _rig.Befriend("cara");
        NostrEvent Wrap() =>
            kind == "message"
                ? Wraps.Chat(alice, _rig.Me.Pub, "sensitive", Start, [NostrTags.Phi, "1"])
                : ToMe(alice, "sensitive", Start, "ops", [cara.Pub], [NostrTags.Phi, "1"]);
        Assert.Equal(LiveVerdict.Admitted, _rig.Live(Wrap()));
        _rig.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        Assert.Equal(LiveVerdict.Rejected, _rig.Live(Wrap()));
    }

    [Theory]
    [InlineData("message")]
    [InlineData("room")]
    [InlineData("held")]
    public void Apply_PhiReplayedAfterItsRowExpired_IsRememberedAndNotStored(string kind)
    {
        var wrap = PhiWrap(kind);
        _rig.Live(wrap);
        _rig.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        var caught = _rig.Pipeline.BeginCatchUp().Apply([_rig.Open(wrap)], _rig.Keys, _rig.Now);

        Assert.Contains(wrap.Id!, caught.Remembered);
        Assert.Empty(caught.Stored);
    }

    [Fact]
    public void Apply_ExpiredPhiThenANewMessageOfTheSameSender_StoresTheNewMessage()
    {
        var alice = _rig.Befriend("alice");
        var old = Wraps.Chat(alice, _rig.Me.Pub, "sensitive", Start, [NostrTags.Phi, "1"]);
        _rig.Live(old);
        _rig.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;
        var fresh = Wraps.Chat(alice, _rig.Me.Pub, "fresh", _rig.Now);

        var caught = _rig
            .Pipeline.BeginCatchUp()
            .Apply([_rig.Open(old), _rig.Open(fresh)], _rig.Keys, _rig.Now);

        Assert.Equal([fresh.Id!], caught.Stored);
        Assert.Equal(["fresh"], _rig.Texts());
    }

    [Fact]
    public void AdmitLive_DuplicateHeldThread_DoesNotRewriteTheNoticeAndAnEvictedRowWritesNone()
    {
        var alice = _rig.Befriend("alice");
        var once = ToMe(alice, "body-once", Start, "once", [Person.New().Pub]);
        _rig.Live(once);
        var notice = _rig.Db.ReadHeldNotice();
        Assert.Equal("1 held group", notice!.Text);
        _rig.Time.Seconds = Start + 5;

        _rig.Live(once);

        Assert.Equal(notice, _rig.Db.ReadHeldNotice());
        Assert.Single(_rig.Db.ListPending());

        var newerThan = Start + 100;
        for (var index = 0; index < 5; index++)
        {
            _rig.Time.Seconds = newerThan + index;
            _rig.Db.InsertPending(
                new PendingThreadWrite(
                    $"newer-{index}",
                    $"newer-{index}",
                    alice.Npub,
                    "[]",
                    null,
                    "seed",
                    _rig.Time.Seconds
                )
            );
        }
        _rig.Db.DeletePending([RumorIds.Of(once, _rig.Keys)]);
        _rig.Time.Seconds = newerThan - 200;
        var evicted = ToMe(alice, "body-old", newerThan - 200, "old", [Person.New().Pub]);
        var before = _rig.Db.ReadHeldNotice()!.Text;

        _rig.Live(evicted);

        Assert.Null(_rig.Db.PendingByRumor(RumorIds.Of(evicted, _rig.Keys)));
        Assert.Equal("1 held group", before);
        Assert.Equal("5 held groups", _rig.Db.ReadHeldNotice()!.Text);
    }

    [Fact]
    public void Apply_TwoWrapsOfOneRoomRumorAndOneOldMessage_NamesEachStoredWrap()
    {
        var alice = _rig.Befriend("alice");
        var cara = _rig.Befriend("cara");
        var first = ToMe(alice, "together", Start, "ops", [cara.Pub]);
        var second = ToMe(alice, "together", Start, "ops", [cara.Pub]);
        var old = Wraps.Chat(alice, _rig.Me.Pub, "old", Start);
        _rig.Live(old);
        Assert.NotEqual(first.Id, second.Id);

        var caught = _rig
            .Pipeline.BeginCatchUp()
            .Apply([_rig.Open(first), _rig.Open(second), _rig.Open(old)], _rig.Keys, Start);

        Assert.Equal(
            new[] { first.Id!, second.Id!, old.Id! }.Order(StringComparer.Ordinal),
            caught.Stored.Order(StringComparer.Ordinal)
        );
        Assert.Single(ThreadRows());
    }

    [Fact]
    public void Apply_MemberRemovedBeforeTheRowIsStored_HoldsTheThreadInstead()
    {
        var alice = _rig.Befriend("alice");
        var cara = _rig.Befriend("cara");
        var wrap = ToMe(alice, "together", Start, "ops", [cara.Pub]);
        var session = _rig.Pipeline.BeginCatchUp();
        PhoneStore.RemoveContact(_rig.Db, "cara");

        var caught = session.Apply([_rig.Open(wrap)], _rig.Keys, Start);

        Assert.Contains(wrap.Id!, caught.Remembered);
        Assert.Empty(caught.Stored);
        Assert.Empty(_rig.Rows("threads"));
        Assert.Equal("together", _rig.Db.PendingByRumor(RumorIds.Of(wrap, _rig.Keys))!.Text);
        Assert.Empty(ThreadRows());
    }

    [Fact]
    public void Apply_ThreadMessagesSentWhileDown_AreStoredOnceAndInOrderOnEveryCatchUp()
    {
        var alice = _rig.Befriend("a");
        var cara = _rig.Befriend("c");
        var one = ToMe(alice, "one", Start, "t", [cara.Pub]);
        var two = ToMe(alice, "two", Start + 1, "t", [cara.Pub]);
        var three = ToMe(alice, "three", Start + 2, "t", [cara.Pub]);

        _rig.CatchUp(two, one);
        _rig.CatchUp(one, two, three);

        var rows = ThreadRows();
        Assert.Equal(["one", "two", "three"], TextsOf(rows));
        Assert.Equal(3, rows.Select(row => row["id"]).Distinct().Count());
    }

    [Fact]
    public void Apply_HeldThreadInCatchUp_IsRememberedSoItIsNotFetchedAgain()
    {
        var alice = _rig.Befriend("a");
        var wrap = ToMe(alice, "held", Start, "t", [Person.New().Pub]);

        var remembered = _rig.CatchUp(wrap);

        Assert.Contains(wrap.Id!, remembered);
        Assert.Single(_rig.Db.ListPending());
    }
}
