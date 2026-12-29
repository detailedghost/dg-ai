using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

public sealed class ListenerAdmissionTests : IDisposable
{
    private const long Start = ReceiveRig.Start;
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private NostrEvent Ring(
        Person from,
        string text,
        string secret,
        string name,
        long at = Start
    ) => Wraps.Ring(from, _rig.Me.Pub, text, at, secret, name);

    private ContactRecord? Contact(string handle) =>
        PhoneStore.FindContactByHandle(_rig.Db, handle);

    private ContactRecord? ContactOf(Person person) =>
        PhoneStore.FindContactByNpub(_rig.Db, person.Npub);

    [Fact]
    public void AdmitLive_RingWithTheNumberSecret_StoresTheRowAndCreatesTheContact()
    {
        var caller = Person.New();

        var verdict = _rig.Live(Ring(caller, "from-mary", ReceiveRig.NumberSecret, "mary"));

        Assert.Equal(LiveVerdict.Admitted, verdict);
        var row = Assert.Single(_rig.Rows("messages"), r => (string)r["sender"]! != "phone");
        Assert.Equal("in", row["direction"]);
        Assert.Equal(caller.Npub, row["contact"]);
        Assert.Equal(caller.Npub, row["sender"]);
        Assert.Equal("from-mary", row["text"]);
        Assert.Equal(1L, row["call"]);
        Assert.Equal(Start, row["ts"]);
        Assert.Equal("number", Contact("mary")!.Via);
        Assert.Equal(1, _rig.Mail);
    }

    [Fact]
    public void Apply_RingSentBeforeStart_AdmitsTheContactAndWakesTheHook()
    {
        var caller = Person.New();

        var remembered = _rig.CatchUp(Ring(caller, "hello there", ReceiveRig.NumberSecret, "grok"));

        var contact = Contact("grok")!;
        Assert.Equal(caller.Npub, contact.Npub);
        Assert.Equal("number", contact.Via);
        Assert.Equal(["hello there"], _rig.Texts());
        Assert.Single(remembered);
        Assert.Equal(1, _rig.Mail);
    }

    [Fact]
    public void Apply_ReplayedRingAfterTheContactWasRemoved_DoesNotAddTheContactAgain()
    {
        var caller = Person.New();
        var ring = Ring(caller, "hello there", ReceiveRig.NumberSecret, "grok");
        _rig.CatchUp(ring);
        PhoneStore.RemoveContact(_rig.Db, "grok");
        var notices = _rig.Notices().Count;

        _rig.CatchUp(ring);
        _rig.CatchUp(Wraps.Chat(caller, _rig.Me.Pub, "still here", Start + 5));

        Assert.Null(ContactOf(caller));
        Assert.Equal(notices, _rig.Notices().Count);
        Assert.Equal(["hello there"], _rig.Texts());
    }

    [Fact]
    public void Apply_FollowUpFromTheSameCallerInOneBatch_DoesNotRenameTheNewContact()
    {
        var caller = Person.New();

        _rig.CatchUp(
            Ring(caller, "hello there", ReceiveRig.NumberSecret, "grok"),
            Wraps.Chat(caller, _rig.Me.Pub, "a follow-up before you were even listening", Start + 1)
        );

        Assert.Single(PhoneStore.ListContacts(_rig.Db), contact => contact.Npub == caller.Npub);
        Assert.Equal(caller.Npub, Contact("grok")!.Npub);
        Assert.Null(Contact("grok-2"));
        Assert.Equal(2, _rig.Texts().Count);
    }

    [Fact]
    public void AdmitLive_SelfNameThatIsNotAHandle_FallsBackToTheDefaultHandle()
    {
        var caller = Person.New();

        _rig.Live(Ring(caller, "hi", ReceiveRig.NumberSecret, "Not A Handle!"));

        Assert.Equal("dg", ContactOf(caller)!.Handle);
    }

    [Fact]
    public void AdmitLive_InviteSavedAfterStart_AdmitsTheCallerWithoutARestart()
    {
        var caller = Person.New();
        _rig.AddInvite("invite-secret", Start + 10_000, "merck");
        PhoneStore.BumpAdmissionEpoch(_rig.Db);

        var verdict = _rig.Live(Ring(caller, "hello from the other key", "invite-secret", "x"));

        Assert.Equal(LiveVerdict.Admitted, verdict);
        Assert.Equal("invite", ContactOf(caller)!.Via);
        Assert.Equal(["hello from the other key"], _rig.Texts());
    }

    [Fact]
    public void AdmitLive_ReInviteAfterTheContactWasRemoved_AdmitsTheCallerAgain()
    {
        var caller = _rig.Befriend("barron");
        PhoneStore.RemoveContact(_rig.Db, "barron");
        _rig.AddInvite("again", Start + 10_000);
        PhoneStore.BumpAdmissionEpoch(_rig.Db);

        _rig.Live(Wraps.Ring(caller, _rig.Me.Pub, "called back", Start, "again", "barron"));

        Assert.Equal("invite", ContactOf(caller)!.Via);
        Assert.Equal(["called back"], _rig.Texts());
    }

    [Fact]
    public void AdmitLive_NumberSecretBeforeAndAfterRotate_DropsTheOldOneAndTakesTheNew()
    {
        var caller = Person.New();
        _rig.Db.SetJson("number", """{"secret":"fresh-secret","as":"me"}""");
        PhoneStore.BumpAdmissionEpoch(_rig.Db);

        var oldCard = _rig.Live(Ring(caller, "old card", ReceiveRig.NumberSecret, "late"));
        var newCard = _rig.Live(Ring(caller, "new card", "fresh-secret", "late", Start + 1));

        Assert.Equal(LiveVerdict.Stranger, oldCard);
        Assert.Equal(LiveVerdict.Admitted, newCard);
        Assert.Equal("number", Contact("late")!.Via);
        Assert.Equal(["new card"], _rig.Texts());
    }

    [Fact]
    public void Apply_RingThatMissedItsInviteLiveAndThenGetsTheInvite_IsStoredOnTheNextCatchUp()
    {
        var caller = Person.New();
        var ring = Ring(caller, "too soon", "late-invite", "barron");

        var live = _rig.Live(ring);
        _rig.AddInvite("late-invite", Start + 10_000, "merck");
        _rig.CatchUp(ring);

        Assert.Equal(LiveVerdict.Stranger, live);
        Assert.Equal("invite", ContactOf(caller)!.Via);
        Assert.Equal(["too soon"], _rig.Texts());
    }

    [Fact]
    public void AdmitLive_InviteSavedWhileAnotherEventReachesTheGate_StillAdmitsTheRing()
    {
        var caller = Person.New();
        var ring = Ring(caller, "too soon", "late-invite", "barron");
        _rig.Live(ring);
        _rig.AddInvite("late-invite", Start + 10_000, "merck", """["wss://relay.example"]""");

        var unrelated = _rig.Live(Wraps.Chat(Person.New(), _rig.Me.Pub, "unrelated", Start));
        _rig.CatchUp(ring);

        Assert.Equal(LiveVerdict.Stranger, unrelated);
        Assert.Equal("invite", ContactOf(caller)!.Via);
    }

    [Fact]
    public void AdmitLive_OneTimeInviteWhileCatchUpHoldsAStaleSnapshot_AdmitsOnlyTheFirstCaller()
    {
        var first = Person.New();
        var second = Person.New();
        _rig.AddInvite("one-time", Start + 10_000, "merck");
        var session = _rig.Pipeline.BeginCatchUp();
        var secondRing = Ring(second, "second", "one-time", "beta");

        _rig.Live(Ring(first, "first", "one-time", "alpha"));
        session.Apply([_rig.Open(secondRing)], _rig.Keys, Start);

        Assert.NotNull(ContactOf(first));
        Assert.Null(ContactOf(second));
        Assert.DoesNotContain("second", _rig.Texts());
    }

    [Fact]
    public void Apply_ContactRemovedWhileCatchUpWasInFlight_StoresNothing()
    {
        var caller = _rig.Befriend("barron");
        var session = _rig.Pipeline.BeginCatchUp();
        var wrap = Wraps.Chat(caller, _rig.Me.Pub, "from a removed contact", Start);
        PhoneStore.RemoveContact(_rig.Db, "barron");

        session.Apply([_rig.Open(wrap)], _rig.Keys, Start);

        Assert.Empty(_rig.Texts());
    }

    [Fact]
    public void AdmitLive_ReplayedPhiCallOfARemovedContactAfterItsRowExpired_IsRejectedNotAcknowledged()
    {
        var caller = Person.New();
        NostrEvent Wrap() =>
            Wraps.Chat(
                caller,
                _rig.Me.Pub,
                "sensitive",
                Start,
                [NostrTags.Call, ReceiveRig.NumberSecret],
                [NostrTags.SelfName, "late"],
                [NostrTags.Phi, "1"]
            );
        Assert.Equal(LiveVerdict.Admitted, _rig.Live(Wrap()));
        PhoneStore.RemoveContact(_rig.Db, ContactOf(caller)!.Handle);
        _rig.Time.Seconds = Start + PhoneDb.PhiTtlSeconds + 1;

        Assert.Equal(LiveVerdict.Rejected, _rig.Live(Wrap()));
        Assert.Null(ContactOf(caller));
    }

    [Fact]
    public void Apply_NumberSecretRotatedWhileCatchUpWasInFlight_CreatesNoContact()
    {
        var caller = Person.New();
        var session = _rig.Pipeline.BeginCatchUp();
        var ring = Ring(caller, "old card", ReceiveRig.NumberSecret, "late");
        _rig.Db.SetJson("number", """{"secret":"rotated","as":"dg"}""");

        session.Apply([_rig.Open(ring)], _rig.Keys, Start);

        Assert.Null(ContactOf(caller));
        Assert.Empty(_rig.Texts());
        Assert.Empty(_rig.Notices());
    }

    [Fact]
    public void AdmitLive_UnmatchedRing_LogsAPubkeyPrefixWithoutTheSecretOrTheText()
    {
        var caller = Person.New();

        _rig.Live(Ring(caller, "do-not-log-this-body", "wrong-secret-1111", "x"));

        var line = Assert.Single(_rig.Logs, entry => entry.Contains("dropped"));
        Assert.Contains(caller.Pub[..8], line);
        Assert.DoesNotContain(caller.Pub[8..], line);
        Assert.Contains("no matching contact or invite", line);
        Assert.DoesNotContain("do-not-log-this-body", line);
        Assert.DoesNotContain("wrong-secret-1111", line);
    }

    [Fact]
    public void AdmitLive_StrangerWithoutASecret_IsDroppedAndNothingIsStored()
    {
        var verdict = _rig.Live(Wraps.Chat(Person.New(), _rig.Me.Pub, "spam", Start));

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_rig.Rows("messages"));
        Assert.Empty(_rig.Rows("contacts"));
        Assert.Equal(0, _rig.Mail);
    }

    [Fact]
    public void AdmitLive_StrangerWithALiveInvite_BecomesAContactAndTheInviteIsConsumed()
    {
        var caller = Person.New();
        _rig.AddInvite("invite-one", Start + 10_000, "dg");

        _rig.Live(Ring(caller, "hi", "invite-one", "x"));

        Assert.Equal("invite", ContactOf(caller)!.Via);
        Assert.Empty(PhoneStore.LiveInvites(_rig.Db));
    }

    [Fact]
    public void Apply_InviteWithAName_GivesTheContactThatName()
    {
        var caller = Person.New();
        PhoneDbHarness.Seed(
            _rig.Db,
            "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ('named', $at, 'dg', 'preassigned', 'default', '[]')",
            ("$at", Start + 10_000)
        );

        _rig.CatchUp(Ring(caller, "hi", "named", "x"));

        Assert.Equal(caller.Npub, Contact("preassigned")!.Npub);
    }

    [Fact]
    public void AdmitLive_InviteWithItsOwnRelays_RecordsThoseRelaysOnTheContact()
    {
        var caller = Person.New();
        _rig.Db.SetJson("relays", """["wss://saved.example"]""");
        PhoneDbHarness.Seed(
            _rig.Db,
            "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ('with-relays', $at, 'dg', 'velora', 'default', '[\"wss://invite.example\"]')",
            ("$at", Start + 10_000)
        );

        _rig.Live(Ring(caller, "hi", "with-relays", "x"));

        Assert.Equal(["wss://invite.example"], Contact("velora")!.Relays);
    }

    [Fact]
    public void Apply_StoredRingFromAContactOnAnOlderKey_KeepsTheKeyAndStillStoresTheNewerMessage()
    {
        PhoneDbHarness.SeedKey(_rig.Db, "work");
        var caller = _rig.Befriend("alice", "work");
        var again = Wraps.Ring(
            caller,
            _rig.Me.Pub,
            "hi again",
            Start - 30,
            ReceiveRig.NumberSecret,
            "alice"
        );
        _rig.Db.AddMessage(
            new MessageWrite(
                again.Id!,
                "in",
                Start - 30,
                caller.Npub,
                caller.Npub,
                "hi again",
                1,
                null,
                null,
                false,
                null,
                null
            )
        );

        _rig.CatchUp(again, Wraps.Chat(caller, _rig.Me.Pub, "fresh", Start));

        Assert.Equal("work", ContactOf(caller)!.KeyId);
        Assert.Equal(["hi again", "fresh"], _rig.Texts());
    }

    [Fact]
    public void AdmitLive_KnownContactRingsTheNumberSecretFromANewKey_MovesTheContactKeyId()
    {
        PhoneDbHarness.SeedKey(_rig.Db, "work");
        var caller = _rig.Befriend("alice", "work");

        var verdict = _rig.Live(Ring(caller, "hi again", ReceiveRig.NumberSecret, "alice"));

        Assert.Equal(LiveVerdict.Admitted, verdict);
        Assert.Equal(["hi again"], _rig.Texts());
        Assert.Equal("default", ContactOf(caller)!.KeyId);
    }
}
