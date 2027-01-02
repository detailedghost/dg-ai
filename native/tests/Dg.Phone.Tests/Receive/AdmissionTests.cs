using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Receive;

public sealed class AdmissionTests : IDisposable
{
    private const long Start = ReceiveRig.Start;
    private const string Wrong = "wrong-secret-9999";
    private readonly ReceiveRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private string LastLog => Assert.Single(_rig.Logs);

    private LiveVerdict Ring(Person from, long at, string secret, string name = "x") =>
        _rig.Live(Wraps.Ring(from, _rig.Me.Pub, "hi", at, secret, name));

    [Fact]
    public void AdmitLive_RumorExactlyAtTheWindowEdge_IsAdmittedAndOneSecondOlderIsDropped()
    {
        var alice = _rig.Befriend("alice");

        var edge = _rig.Live(
            Wraps.Chat(alice, _rig.Me.Pub, "edge", Start - PhoneDb.MessageTtlSeconds)
        );
        var older = _rig.Live(
            Wraps.Chat(alice, _rig.Me.Pub, "older", Start - PhoneDb.MessageTtlSeconds - 1)
        );

        Assert.Equal(LiveVerdict.Admitted, edge);
        Assert.Equal(LiveVerdict.Stranger, older);
        Assert.Equal($"phone: dropped {alice.Pub[..8]}: older than the message window", LastLog);
    }

    [Fact]
    public void AdmitLive_RumorAtTheFutureEdge_IsAdmittedAndOneSecondAheadIsDropped()
    {
        var alice = _rig.Befriend("alice");

        var edge = _rig.Live(Wraps.Chat(alice, _rig.Me.Pub, "edge", Start + 300));
        var ahead = _rig.Live(Wraps.Chat(alice, _rig.Me.Pub, "ahead", Start + 301));

        Assert.Equal(LiveVerdict.Admitted, edge);
        Assert.Equal(LiveVerdict.Stranger, ahead);
        Assert.Equal($"phone: dropped {alice.Pub[..8]}: ahead of the clock", LastLog);
    }

    [Theory]
    [InlineData("number-secret-000")]
    [InlineData("number-secret-00011")]
    [InlineData("")]
    [InlineData("NUMBER-SECRET-0001")]
    public void AdmitLive_SecretThatIsNotExactlyTheNumberSecret_IsDropped(string secret)
    {
        var verdict = Ring(Person.New(), Start, secret);

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_rig.Rows("contacts"));
    }

    [Fact]
    public void AdmitLive_NoNumberSavedAndAnEmptySecret_IsNeverAMatch()
    {
        using var bare = new ReceiveRig(withNumber: false);

        var verdict = bare.Live(Wraps.Ring(Person.New(), bare.Me.Pub, "hi", Start, "", "x"));

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(bare.Rows("contacts"));
    }

    [Fact]
    public void AdmitLive_WrongSecretFirstAndRightSecretSecond_StillMatches()
    {
        var caller = Person.New();

        var verdict = _rig.Live(
            Wraps.Build(
                caller,
                _rig.Me.Pub,
                NostrKinds.Chat,
                "hi",
                [
                    [NostrTags.Call, Wrong],
                    [NostrTags.Call, ReceiveRig.NumberSecret],
                    [NostrTags.SelfName, "late"],
                ],
                Start
            )
        );

        Assert.Equal(LiveVerdict.Admitted, verdict);
        Assert.Equal("late", PhoneStore.FindContactByNpub(_rig.Db, caller.Npub)!.Handle);
    }

    [Fact]
    public void AdmitLive_FileMessageFromAStrangerWithTheNumberSecret_IsDropped()
    {
        var caller = Person.New();

        var verdict = _rig.Live(
            Wraps.Build(
                caller,
                _rig.Me.Pub,
                NostrKinds.FileMessage,
                "dg-wormhole:" + new string('a', 64),
                [
                    [NostrTags.Call, ReceiveRig.NumberSecret],
                ],
                Start
            )
        );

        Assert.Equal(LiveVerdict.Stranger, verdict);
        Assert.Empty(_rig.Rows("contacts"));
        Assert.Empty(_rig.Rows("image_fetches"));
    }

    [Fact]
    public void AdmitLive_InviteAtItsExpiryInstant_IsExpiredAndOneSecondBeforeIsLive()
    {
        var late = Person.New();
        var early = Person.New();
        _rig.AddInvite("edge-one", Start, "dg");
        _rig.AddInvite("edge-two", Start + 1, "dg");
        PhoneStore.BumpAdmissionEpoch(_rig.Db);

        var expired = Ring(late, Start, "edge-one");
        var live = Ring(early, Start, "edge-two");

        Assert.Equal(LiveVerdict.Stranger, expired);
        Assert.Equal(LiveVerdict.Admitted, live);
    }

    [Fact]
    public void AdmitLive_OneTimeInvite_AdmitsTheFirstCallerAndNotTheSecond()
    {
        _rig.AddInvite("one-time", Start + 100, "dg");
        PhoneStore.BumpAdmissionEpoch(_rig.Db);

        var first = Ring(Person.New(), Start, "one-time");
        var second = Ring(Person.New(), Start + 1, "one-time");

        Assert.Equal(LiveVerdict.Admitted, first);
        Assert.Equal(LiveVerdict.Stranger, second);
        Assert.Single(_rig.Rows("contacts"));
    }

    [Theory]
    [InlineData("merc", "kit", "merc")]
    [InlineData(null, "kit", "kit")]
    [InlineData(null, "", "dg")]
    public void AdmitLive_InviteName_BeatsTheSelfNameWhichBeatsTheDefault(
        string? inviteName,
        string selfName,
        string expected
    )
    {
        var caller = Person.New();
        SeedNamedInvite(inviteName);

        Ring(caller, Start, "named", selfName);

        Assert.Equal(expected, PhoneStore.FindContactByNpub(_rig.Db, caller.Npub)!.Handle);
    }

    [Fact]
    public void AdmitLive_TakenHandle_GetsTheNextFreeNumberedOne()
    {
        _rig.Befriend("twin");

        Ring(Person.New(), Start, ReceiveRig.NumberSecret, "twin");
        Ring(Person.New(), Start + 1, ReceiveRig.NumberSecret, "twin");

        Assert.Equal(
            ["twin", "twin-2", "twin-3"],
            PhoneStore.ListContacts(_rig.Db).Select(contact => contact.Handle).Order().ToArray()
        );
    }

    [Fact]
    public void AdmitLive_OnlyTheFirstSelfNameTagCounts()
    {
        var caller = Person.New();

        _rig.Live(
            Wraps.Build(
                caller,
                _rig.Me.Pub,
                NostrKinds.Chat,
                "hi",
                [
                    [NostrTags.Call, ReceiveRig.NumberSecret],
                    [NostrTags.SelfName, ""],
                    [NostrTags.SelfName, "second"],
                ],
                Start
            )
        );

        Assert.Equal("dg", PhoneStore.FindContactByNpub(_rig.Db, caller.Npub)!.Handle);
    }

    [Fact]
    public void AdmitLive_KnownContactSendingAFileMessage_IsAdmittedWithoutASecret()
    {
        var alice = _rig.Befriend("alice");

        var verdict = _rig.Live(
            Wraps.Build(
                alice,
                _rig.Me.Pub,
                NostrKinds.FileMessage,
                "https://evil.example/blob",
                [
                    ["x", new string('a', 64)],
                ],
                Start
            )
        );

        Assert.Equal(LiveVerdict.Admitted, verdict);
        Assert.Equal(["[image unavailable: bad offer]"], _rig.Texts());
    }

    private NostrEvent Image(Person from, char digit) =>
        Wraps.Build(
            from,
            _rig.Me.Pub,
            NostrKinds.FileMessage,
            "dg-wormhole:" + new string(digit, 64),
            [
                ["file-type", "image/png"],
                ["encryption-algorithm", "aes-gcm"],
                ["decryption-key", new string('c', 64)],
                ["decryption-nonce", new string('d', 24)],
                ["x", new string(digit, 64)],
                ["ox", new string('b', 64)],
                ["size", "100"],
            ],
            Start
        );

    [Fact]
    public void AdmitLive_ContactWithEightPendingImages_RefusesTheNinthAndStillTakesAnotherContacts()
    {
        _rig.Db.SetJson("files", "true");
        var alice = _rig.Befriend("alice");
        var bob = _rig.Befriend("bob");
        foreach (var digit in "12345678")
            _rig.Live(Image(alice, digit));
        Assert.Equal(8, _rig.Rows("image_fetches").Count);

        _rig.Live(Image(alice, '9'));
        _rig.Live(Image(bob, 'a'));

        Assert.Equal(8, _rig.Rows("image_fetches").Count(row => (string)row["sender"]! == alice.Pub));
        Assert.Single(_rig.Rows("image_fetches"), row => (string)row["sender"]! == bob.Pub);
        Assert.Single(_rig.Texts(), static text => text == "[image unavailable: too many pending]");
    }

    [Fact]
    public void AdmitLive_KnownContactChatWithoutASecret_IsNotAReaccept()
    {
        PhoneDbHarness.SeedKey(_rig.Db, "work");
        var alice = _rig.Befriend("alice", "work");

        _rig.Live(Wraps.Chat(alice, _rig.Me.Pub, "plain", Start));

        Assert.Equal("work", PhoneStore.FindContactByNpub(_rig.Db, alice.Npub)!.KeyId);
    }

    private void SeedNamedInvite(string? inviteName) =>
        PhoneDbHarness.Seed(
            _rig.Db,
            "INSERT INTO invites (secret, expires_at, as_name, name, key_id, relays) VALUES ('named', $at, 'dg', $name, 'default', '[]')",
            ("$at", Start + 100),
            ("$name", inviteName)
        );
}
