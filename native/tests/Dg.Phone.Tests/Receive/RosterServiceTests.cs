using Dg.Phone.Crypto;
using Dg.Phone.Direct;
using Dg.Phone.Direct.Link;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Receive;

public sealed class RosterServiceTests : IDisposable
{
    private const long Start = ReceiveRig.Start;
    private readonly ReceiveRig _rig = new(rosters: true);

    public void Dispose() => _rig.Dispose();

    private RosterService Service => _rig.Rosters!;

    private RosterAgent LiveAgent(string handle = "kit", string runtime = "claude")
    {
        var person = _rig.KeySource.Ensure($"agent-{handle}");
        _rig.Db.PutIdentity(handle, $"agent-{handle}", runtime);
        _rig.Discovery.Found.Add(new DiscoveredAgent(runtime, handle, handle, true));
        return new RosterAgent(handle, person.Npub, runtime);
    }

    private static RosterAgent Foreign(string handle, string runtime) =>
        new(handle, Person.New().Npub, runtime);

    private ContactRecord? Handle(string handle) => PhoneStore.FindContactByHandle(_rig.Db, handle);

    private (NostrEvent Wrap, NostrEvent Rumor) OnlyRoster(Person to) =>
        Assert.Single(_rig.Opened(to, NostrKinds.Roster));

    private static string Tag(NostrEvent rumor, string name) =>
        rumor.Tags.First(tag => tag[0] == name)[1];

    [Fact]
    public async Task HandleIncomingAsync_OfferFromAPairedContact_AppliesItAndRepliesWithOurRoster()
    {
        var mine = LiveAgent();
        var box = _rig.Befriend("box");
        var theirs = Foreign("ada", "codex");
        var control = RosterWraps.Control(box, "offer", RosterDocument.Serialize([theirs]), Start);

        await Service.HandleIncomingAsync(control, CancellationToken.None);

        Assert.Equal(box.Npub, Handle("ada")!.OriginNpub);
        var (wrap, rumor) = OnlyRoster(box);
        Assert.Equal(NostrKinds.GiftWrap, wrap.Kind);
        Assert.Equal("reply", Tag(rumor, RosterDocument.IntentTag));
        Assert.Equal([mine], RosterDocument.Parse(Tag(rumor, RosterDocument.BodyTag)));
        Assert.DoesNotContain("nsec", string.Join(',', rumor.Tags.SelectMany(tag => tag)));
        Assert.Equal(RosterDocument.Hash([mine]), _rig.Db.ReadRosterSent(box.Npub));
    }

    [Fact]
    public async Task HandleIncomingAsync_UpdateFromAPairedContact_AppliesItAndSendsNothing()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        var kit = Foreign("kit2", "claude");

        await Service.HandleIncomingAsync(
            RosterWraps.Control(box, "update", RosterDocument.Serialize([kit]), Start),
            CancellationToken.None
        );

        Assert.Equal(box.Npub, Handle("kit2")!.OriginNpub);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task HandleIncomingAsync_OfferFromAStranger_IsHeldNotStored()
    {
        LiveAgent();
        var stranger = Person.New();
        var before = PhoneStore.ListContacts(_rig.Db).Count;

        await Service.HandleIncomingAsync(
            RosterWraps.Control(
                stranger,
                "offer",
                RosterDocument.Serialize([Foreign("ada", "codex")]),
                Start
            ),
            CancellationToken.None
        );

        Assert.Equal(before, PhoneStore.ListContacts(_rig.Db).Count);
        Assert.Equal("offer", _rig.Db.TakeHeldRoster(stranger.Npub)!.Intent);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task HandleIncomingAsync_RostersFromManyStrangers_LoadTheKeysOnceAndHoldNothingFromOurOwnKey()
    {
        LiveAgent();
        var before = _rig.KeySource.Loads;
        var roster = RosterDocument.Serialize([Foreign("ada", "codex")]);

        await Service.HandleIncomingAsync(RosterWraps.Control(_rig.Me, "offer", roster, Start), CancellationToken.None);
        var afterFirst = _rig.KeySource.Loads;
        for (var i = 0; i < 5; i++)
            await Service.HandleIncomingAsync(RosterWraps.Control(Person.New(), "offer", roster, Start), CancellationToken.None);

        Assert.Null(_rig.Db.TakeHeldRoster(_rig.Me.Npub));
        Assert.True(afterFirst > before);
        Assert.Equal(afterFirst, _rig.KeySource.Loads);
    }

    [Fact]
    public async Task HandleIncomingAsync_UnknownVersion_LeavesTheContactsAlone()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        var before = PhoneStore.ListContacts(_rig.Db);

        await Service.HandleIncomingAsync(
            RosterWraps.Control(box, "offer", """{"v":99,"agents":[]}""", Start),
            CancellationToken.None
        );

        Assert.Equal(before.Count, PhoneStore.ListContacts(_rig.Db).Count);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task HandleIncomingAsync_ContactThatArrivedViaRoster_IsNeitherAppliedNorHeldNorAnswered()
    {
        LiveAgent();
        var imported = _rig.Befriend("ada", via: "roster");
        var kit = Foreign("kit2", "claude");

        await Service.HandleIncomingAsync(
            RosterWraps.Control(
                imported,
                "offer",
                RosterDocument.Serialize([kit]),
                Start,
                "imported"
            ),
            CancellationToken.None
        );

        Assert.Null(Handle("kit2"));
        Assert.Null(_rig.Db.TakeHeldRoster(imported.Npub));
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task HandleIncomingAsync_RosterOff_IgnoresTheRosterAndNotesItOnce()
    {
        LiveAgent();
        var peer = _rig.Befriend("peer");
        _rig.Db.SetJson("roster", "false");
        var body = RosterDocument.Serialize([Foreign("kit2", "claude")]);

        await Service.HandleIncomingAsync(
            RosterWraps.Control(peer, "offer", body, Start, "x"),
            CancellationToken.None
        );
        await Service.HandleIncomingAsync(
            RosterWraps.Control(peer, "offer", body, Start, "x2"),
            CancellationToken.None
        );

        Assert.Equal(["phone: roster is off; ignoring a roster"], _rig.Debugged);
        Assert.Null(Handle("kit2"));
        Assert.Null(_rig.Db.TakeHeldRoster(peer.Npub));
        Assert.Equal(["peer"], PhoneStore.ListContacts(_rig.Db).Select(c => c.Handle).ToArray());
    }

    [Fact]
    public async Task AnnounceAsync_HeldRosterForTheCard_IsAppliedBeforeOurOwnIsSent()
    {
        LiveAgent();
        var owner = _rig.Befriend("owner");
        var kit = Foreign("kit2", "claude");
        _rig.Db.HoldRoster(owner.Npub, RosterDocument.Serialize([kit]), "offer");

        await Service.AnnounceAsync(owner.Npub, CancellationToken.None);

        Assert.Equal(kit.Npub, Handle("kit2")!.Npub);
        Assert.Null(_rig.Db.TakeHeldRoster(owner.Npub));
        Assert.Equal("reply", Tag(OnlyRoster(owner).Rumor, RosterDocument.IntentTag));
    }

    [Fact]
    public async Task AnnounceAsync_NothingHeld_OffersOurRoster()
    {
        LiveAgent();
        var owner = _rig.Befriend("owner");

        await Service.AnnounceAsync(owner.Npub, CancellationToken.None);

        Assert.Equal("offer", Tag(OnlyRoster(owner).Rumor, RosterDocument.IntentTag));
    }

    [Fact]
    public async Task AnnounceAsync_RosterOff_SendsNothing()
    {
        LiveAgent();
        var owner = _rig.Befriend("owner");
        _rig.Db.SetJson("roster", "false");

        await Service.AnnounceAsync(owner.Npub, CancellationToken.None);

        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task SendAsync_SameHashTwice_SendsOnlyWhenForced()
    {
        LiveAgent();
        var box = _rig.Befriend("box");

        var first = await Service.SendAsync(
            box.Npub,
            RosterIntent.Update,
            false,
            null,
            null,
            CancellationToken.None
        );
        var again = await Service.SendAsync(
            box.Npub,
            RosterIntent.Update,
            false,
            null,
            null,
            CancellationToken.None
        );
        var forced = await Service.SendAsync(
            box.Npub,
            RosterIntent.Update,
            true,
            null,
            null,
            CancellationToken.None
        );

        Assert.True(first);
        Assert.False(again);
        Assert.True(forced);
        Assert.Equal(2, _rig.Opened(box, NostrKinds.Roster).Count);
    }

    [Fact]
    public async Task SendAsync_RelayThatNeverConfirms_DoesNotRecordTheHash()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        _rig.Pool.Ack = (_, _) => ValueTask.FromResult(new PublishAck(false, "blocked"));

        var sent = await Service.SendAsync(
            box.Npub,
            RosterIntent.Update,
            false,
            null,
            null,
            CancellationToken.None
        );

        Assert.False(sent);
        Assert.Null(_rig.Db.ReadRosterSent(box.Npub));
    }

    [Fact]
    public async Task SendAsync_PoolThatThrows_WritesTheFailureLineAndReturnsFalse()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        _rig.Pool.PublishFault = () => new IOException("down");

        var sent = await Service.SendAsync(
            box.Npub,
            RosterIntent.Update,
            false,
            null,
            null,
            CancellationToken.None
        );

        Assert.False(sent);
        Assert.Equal(["phone: roster was not sent"], _rig.Failures);
        Assert.Single(_rig.Pool.Closed);
    }

    [Fact]
    public async Task SendAsync_DiscoveryFindsNoAgents_SendsAnEmptyRosterLikeTheBun()
    {
        var box = _rig.Befriend("box");

        var sent = await Service.SendAsync(
            box.Npub,
            RosterIntent.Offer,
            true,
            null,
            null,
            CancellationToken.None
        );

        Assert.True(sent);
        Assert.Empty(RosterDocument.Parse(Tag(OnlyRoster(box).Rumor, RosterDocument.BodyTag))!);
    }

    [Fact]
    public async Task SendAsync_NoDiscoverySeam_SendsNothingInsteadOfClearingThePeer()
    {
        var box = _rig.Befriend("box");
        var bare = new RosterService(
            new RosterOptions
            {
                Db = _rig.Db,
                Time = _rig.Time,
                Keys = _rig.KeySource,
                CreatePool = () => _rig.Pool,
            }
        );

        var sent = await bare.SendAsync(
            box.Npub,
            RosterIntent.Offer,
            true,
            null,
            null,
            CancellationToken.None
        );

        Assert.False(sent);
        Assert.Empty(_rig.Pool.Events);
    }

    [Fact]
    public async Task FlushPushAsync_ChangedRoster_PushesOnceAndNotToContactsThatCameFromARoster()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        _rig.Befriend("ada", via: "roster");
        _rig.Time.Seconds = 100;

        Assert.Equal(0, await Service.FlushPushAsync(CancellationToken.None));
        _rig.Time.Seconds = 102;
        Assert.Equal(1, await Service.FlushPushAsync(CancellationToken.None));
        Assert.Equal(0, await Service.FlushPushAsync(CancellationToken.None));

        Assert.Single(_rig.Opened(box, NostrKinds.Roster));
        Assert.Single(_rig.Pool.Events);
    }

    [Fact]
    public async Task LocalRosterAsync_KeyHeldByTheListener_DoesNotLoadItAgain()
    {
        var mine = LiveAgent();
        var secret = _rig.KeySource.Ensure("agent-kit").Secret;
        var held = new KeyEntry("agent-kit", Convert.ToHexStringLower(Schnorr.GetPublicKey(secret)), secret);
        var service = new RosterService(
            new RosterOptions
            {
                Db = _rig.Db,
                Time = _rig.Time,
                Keys = _rig.KeySource,
                CreatePool = () => _rig.Pool,
                Discovery = _rig.Discovery,
                HeldKeys = () => [held],
            }
        );
        var before = _rig.KeySource.Loads;

        var agents = await service.LocalRosterAsync(CancellationToken.None);

        Assert.Equal([mine], agents);
        Assert.Equal(before, _rig.KeySource.Loads);
    }

    [Fact]
    public async Task FlushPushAsync_IdleTicks_LeaveTheStoredPushStateAlone()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        _rig.Time.Seconds = 100;
        await Service.FlushPushAsync(CancellationToken.None);
        _rig.Time.Seconds = 102;
        await Service.FlushPushAsync(CancellationToken.None);
        _rig.Time.Seconds = 110;
        await Service.FlushPushAsync(CancellationToken.None);
        var idle = _rig.Db.GetJson(PushState.Setting);

        _rig.Time.Seconds = 200;
        await Service.FlushPushAsync(CancellationToken.None);

        Assert.False(PushState.FromJson(idle)!.Dirty);
        Assert.Equal(idle, _rig.Db.GetJson(PushState.Setting));
    }

    private Task ReceiveReplyAsync(
        Person bob,
        long createdAt,
        RosterIntent intent = RosterIntent.Reply,
        params RosterAgent[] agents
    ) =>
        Service
            .HandleIncomingAsync(
                new ControlRumor(
                    $"reply-{createdAt}",
                    "w",
                    NostrKinds.Roster,
                    bob.Pub,
                    "default",
                    createdAt,
                    [["dg-roster", intent.ToTag()], ["dg-agents", RosterDocument.Serialize(agents)]]
                ),
                CancellationToken.None
            )
            .AsTask();

    [Fact]
    public async Task HandleIncomingAsync_OlderRosterArrivesLast_KeepsTheNewerOne()
    {
        var bob = _rig.Befriend("bob");
        var now = _rig.Time.Seconds;

        await ReceiveReplyAsync(bob, now - 10, RosterIntent.Update, new RosterAgent("new", Person.New().Npub, null));
        await ReceiveReplyAsync(bob, now - 20, RosterIntent.Update, new RosterAgent("old", Person.New().Npub, null));

        Assert.NotNull(PhoneStore.FindContactByHandle(_rig.Db, "new"));
        Assert.Null(PhoneStore.FindContactByHandle(_rig.Db, "old"));
    }

    [Fact]
    public async Task HandleIncomingAsync_SenderClockIsAhead_KeepsTheNewerRoster()
    {
        var bob = _rig.Befriend("bob");
        var now = _rig.Time.Seconds;

        await ReceiveReplyAsync(bob, now + 100, RosterIntent.Update, new RosterAgent("new", Person.New().Npub, null));
        await ReceiveReplyAsync(bob, now + 50, RosterIntent.Update, new RosterAgent("old", Person.New().Npub, null));

        Assert.NotNull(PhoneStore.FindContactByHandle(_rig.Db, "new"));
        Assert.Null(PhoneStore.FindContactByHandle(_rig.Db, "old"));
    }

    [Fact]
    public async Task HandleIncomingAsync_RosterFarAheadOfTheClock_IsIgnoredAndDoesNotBlockALaterOne()
    {
        var bob = _rig.Befriend("bob");
        var now = _rig.Time.Seconds;

        await ReceiveReplyAsync(bob, now + ThreadRules.FutureSkewSeconds + 1, RosterIntent.Offer, new RosterAgent("far", Person.New().Npub, null));
        Assert.Null(PhoneStore.FindContactByHandle(_rig.Db, "far"));
        Assert.Empty(_rig.Pool.Published);
        await ReceiveReplyAsync(bob, now, RosterIntent.Update, new RosterAgent("right", Person.New().Npub, null));

        Assert.NotNull(PhoneStore.FindContactByHandle(_rig.Db, "right"));
    }

    [Fact]
    public async Task AskForReceiptsAsync_FirstMachinesCannotBeReached_AsksTheLaterOnesNext()
    {
        List<string> pubs = [];
        for (var index = 0; index < RosterFlush.Fanout + 2; index++)
            pubs.Add(_rig.Befriend($"peer-{index:d2}").Pub);
        HashSet<string> asked = new(StringComparer.Ordinal);
        _rig.Pool.Ack = (_, wrap) =>
        {
            asked.UnionWith(wrap.Tags.Where(static tag => tag[0] == "p").Select(static tag => tag[1]));
            return ValueTask.FromResult(new PublishAck(false, "blocked"));
        };

        await Service.AskForReceiptsAsync(_rig.Time.Seconds, CancellationToken.None);
        await Service.AskForReceiptsAsync(_rig.Time.Seconds, CancellationToken.None);

        Assert.Empty(pubs.Except(asked));
    }

    [Fact]
    public async Task AskForReceiptsAsync_MachineAnswersTheOffer_ReturnsTheTimeOfTheOffer()
    {
        var bob = _rig.Befriend("bob");
        var asked = _rig.Time.Seconds;

        Assert.Equal(0, await Service.AskForReceiptsAsync(asked, CancellationToken.None));
        Assert.Single(_rig.Pool.Published);
        _rig.Time.Seconds += 60;
        await ReceiveReplyAsync(bob, asked + 1, RosterIntent.Update);
        Assert.Equal(0, await Service.AskForReceiptsAsync(asked, CancellationToken.None));

        await ReceiveReplyAsync(bob, asked + 2);

        Assert.Equal(asked, await Service.AskForReceiptsAsync(asked, CancellationToken.None));
        Assert.Single(_rig.Pool.Published);
    }

    [Fact]
    public async Task AskForReceiptsAsync_AnswerToAnEarlierOffer_DoesNotCount()
    {
        var bob = _rig.Befriend("bob");
        await Service.AskForReceiptsAsync(_rig.Time.Seconds, CancellationToken.None);

        await ReceiveReplyAsync(bob, _rig.Time.Seconds - 3_600);

        Assert.Equal(0, await Service.AskForReceiptsAsync(_rig.Time.Seconds, CancellationToken.None));
    }

    [Fact]
    public async Task AskForReceiptsAsync_OfferWasNotSent_IgnoresALateReplyAndOffersAgain()
    {
        var bob = _rig.Befriend("bob");
        _rig.Pool.Ack = static (_, _) => ValueTask.FromResult(new PublishAck(false, "blocked"));
        await Service.AskForReceiptsAsync(_rig.Time.Seconds, CancellationToken.None);
        var sent = _rig.Pool.Published.Count;

        await ReceiveReplyAsync(bob, _rig.Time.Seconds + 1);

        Assert.Equal(0, await Service.AskForReceiptsAsync(_rig.Time.Seconds, CancellationToken.None));
        Assert.True(_rig.Pool.Published.Count > sent);
    }

    [Fact]
    public async Task AskForReceiptsAsync_NoAnswer_AsksAgainAfterOneDay()
    {
        _rig.Befriend("bob");
        var since = _rig.Time.Seconds;
        await Service.AskForReceiptsAsync(since, CancellationToken.None);
        _rig.Time.Seconds += (24 * 60 * 60) - 1;
        await Service.AskForReceiptsAsync(since, CancellationToken.None);
        Assert.Single(_rig.Pool.Published);

        _rig.Time.Seconds += 1;
        await Service.AskForReceiptsAsync(since, CancellationToken.None);

        Assert.Equal(2, _rig.Pool.Published.Count);
    }

    [Fact]
    public async Task FlushPushAsync_EveryRelayRejects_BacksOffBeforeTheNextAttempt()
    {
        LiveAgent();
        _rig.Befriend("box");
        _rig.Pool.Ack = (_, _) => ValueTask.FromResult(new PublishAck(false));

        for (var at = 100L; at <= 110; at += 2)
        {
            _rig.Time.Seconds = at;
            await Service.FlushPushAsync(CancellationToken.None);
        }
        var insideTheBackoff = _rig.Pool.Published.Count;
        _rig.Time.Seconds = 113;
        await Service.FlushPushAsync(CancellationToken.None);
        _rig.Time.Seconds = 115;
        await Service.FlushPushAsync(CancellationToken.None);

        Assert.Equal(1, insideTheBackoff);
        Assert.Equal(2, _rig.Pool.Published.Count);
    }

    [Fact]
    public async Task FlushPushAsync_RosterOff_SendsNothingUntilItIsTurnedBackOn()
    {
        LiveAgent();
        _rig.Befriend("owner");
        _rig.Db.SetJson("roster", "false");

        Assert.Equal(0, await Service.FlushPushAsync(CancellationToken.None));
        _rig.Time.Seconds += RosterFlush.DebounceMaxSeconds;
        Assert.Equal(0, await Service.FlushPushAsync(CancellationToken.None));
        Assert.Empty(_rig.Pool.Events);

        _rig.Db.SetJson("roster", "true");
        Assert.Equal(0, await Service.FlushPushAsync(CancellationToken.None));
        _rig.Time.Seconds += RosterFlush.DebounceSeconds;
        Assert.Equal(1, await Service.FlushPushAsync(CancellationToken.None));
    }

    [Fact]
    public async Task SyncIdentitiesAsync_StaleIdentitiesFillTheSendCap_StillGivesTheLiveAgentAKey()
    {
        for (var index = 0; index < 16; index++)
            _rig.Db.PutIdentity($"old{index}", $"agent-old{index}", "codex");
        _rig.Discovery.Found.Add(new DiscoveredAgent("grok", "Warren", "warren", true));

        await Service.SyncIdentitiesAsync(CancellationToken.None);

        Assert.Contains(_rig.Db.ListIdentities(), row => row.Handle == "warren");
        Assert.Equal(
            ["warren"],
            (await Service.LocalRosterAsync(CancellationToken.None))!
                .Select(a => a.Handle)
                .ToArray()
        );
        for (var index = _rig.Db.ListIdentities().Count; index < 64; index++)
            _rig.Db.PutIdentity($"pad{index}", $"agent-pad{index}", "codex");
        Assert.Equal(64, _rig.Db.ListIdentities().Count);
        _rig.Discovery.Found.Clear();
        _rig.Discovery.Found.Add(new DiscoveredAgent("grok", "Kitten", "kitten", true));

        await Service.SyncIdentitiesAsync(CancellationToken.None);

        var handles = _rig.Db.ListIdentities().Select(row => row.Handle).ToList();
        Assert.Contains("kitten", handles);
        Assert.DoesNotContain("old0", handles);
        Assert.Contains("warren", handles);
        Assert.Contains("pad63", handles);
        Assert.Equal(64, handles.Count);
    }

    [Fact]
    public async Task SyncIdentitiesAsync_FullCap_EvictsTheOldestIneligibleAndKeepsAnEligibleOneStoredEarlier()
    {
        _rig.Discovery.Found.Add(new DiscoveredAgent("grok", "Warren", "warren", true));
        await Service.SyncIdentitiesAsync(CancellationToken.None);
        for (var index = 0; index < 63; index++)
            _rig.Db.PutIdentity($"pad{index}", $"agent-pad{index}", "codex");
        Assert.Equal("warren", _rig.Db.IdentityHandlesByAge()[0]);
        Assert.Equal(64, _rig.Db.ListIdentities().Count);
        _rig.Discovery.Found.Add(
            new DiscoveredAgent("codex", "Kitten", "kitten", false, Start - 5)
        );

        await Service.SyncIdentitiesAsync(CancellationToken.None);

        var handles = _rig.Db.ListIdentities().Select(row => row.Handle).ToList();
        Assert.Contains("warren", handles);
        Assert.Contains("kitten", handles);
        Assert.DoesNotContain("pad0", handles);
        Assert.Contains("pad62", handles);
        Assert.Equal(64, handles.Count);
    }

    [Fact]
    public async Task Live_RosterFromAContact_IsAppliedAndAnsweredOnceTheBackgroundWorkSettles()
    {
        var mine = LiveAgent();
        var box = _rig.Befriend("box");
        var kit = Foreign("kit2", "claude");

        var verdict = _rig.Live(
            RosterWraps.Of(box, _rig.Me.Pub, "offer", RosterDocument.Serialize([kit]), Start)
        );
        await _rig.SettleAsync();

        Assert.Equal(LiveVerdict.Known, verdict);
        Assert.Equal(box.Npub, Handle("kit2")!.OriginNpub);
        Assert.Equal(
            [mine],
            RosterDocument.Parse(Tag(OnlyRoster(box).Rumor, RosterDocument.BodyTag))
        );
    }

    [Fact]
    public async Task Live_NewContactByNumber_IsOfferedOurRoster()
    {
        LiveAgent();
        var caller = Person.New();

        _rig.Live(Wraps.Ring(caller, _rig.Me.Pub, "hi", Start, ReceiveRig.NumberSecret, "caller"));
        await _rig.SettleAsync();

        Assert.Equal("offer", Tag(OnlyRoster(caller).Rumor, RosterDocument.IntentTag));
    }

    [Fact]
    public async Task Apply_RosterAndRingInOneCatchUp_AnswersTheSenderOnceAndAnnouncesTheNewContact()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        var caller = Person.New();
        var body = RosterDocument.Serialize([Foreign("kit2", "claude")]);

        _rig.CatchUp(
            RosterWraps.Of(box, _rig.Me.Pub, "offer", body, Start),
            Wraps.Ring(caller, _rig.Me.Pub, "hi", Start + 1, ReceiveRig.NumberSecret, "caller")
        );
        await _rig.SettleAsync();

        Assert.Equal("reply", Tag(OnlyRoster(box).Rumor, RosterDocument.IntentTag));
        Assert.Equal("offer", Tag(OnlyRoster(caller).Rumor, RosterDocument.IntentTag));
        Assert.Equal(["hi"], _rig.Texts());
    }

    [Fact]
    public async Task Apply_RosterThatThenArrivesOnALink_IsAnsweredOnce()
    {
        LiveAgent();
        var box = _rig.Befriend("box");
        var body = RosterDocument.Serialize([Foreign("kit2", "claude")]);
        var wrap = RosterWraps.Of(box, _rig.Me.Pub, "offer", body, Start);
        var seen = new LinkSeen();
        new RelaySeenPipeline(_rig.Pipeline, seen)
            .BeginCatchUp()
            .Apply([_rig.Open(wrap)], _rig.Keys, _rig.Now);

        var linked = seen.Admit(wrap.Id!, () => _rig.Live(wrap), static () => false);
        await _rig.SettleAsync();

        Assert.True(linked.Accepted);
        Assert.Equal("reply", Tag(OnlyRoster(box).Rumor, RosterDocument.IntentTag));
    }

    [Fact]
    public async Task Apply_PeerRosterAndChatTogether_KeepsTheTextAndOnlyAppliesAValidRoster()
    {
        LiveAgent();
        var peer = _rig.Befriend("peer");

        var remembered = _rig.CatchUp(
            RosterWraps.Of(peer, _rig.Me.Pub, "offer", """{"v":99,"agents":[]}""", Start),
            Wraps.Chat(peer, _rig.Me.Pub, "hello from claude", Start + 1)
        );
        await _rig.SettleAsync();

        Assert.Equal(["hello from claude"], _rig.Texts());
        Assert.Equal(2, remembered.Count);
        Assert.Equal(["peer"], PhoneStore.ListContacts(_rig.Db).Select(c => c.Handle).ToArray());
    }

    [Fact]
    public void ForRoster_CapKeepsTheCurrentAgentAndDropsTheRest()
    {
        DiscoveredAgent[] agents =
        [
            new("grok", "Zed", "zed", false),
            new("claude", "Dante", "dante", true),
            new("codex", "Dante", "dante", false),
        ];

        Assert.Equal(
            ["claude"],
            AgentNames.ForRoster(agents, 1, Start).Select(a => a.Runtime).ToArray()
        );
        Assert.Empty(AgentNames.ForRoster(agents, 0, Start));
        Assert.Equal(
            ["zzz", "aaa"],
            AgentNames
                .ForRoster(
                    [new("grok", "Aaa", "aaa", false), new("claude", "Zed", "zzz", true)],
                    2,
                    Start
                )
                .Select(a => a.Handle)
                .ToArray()
        );
    }

    [Fact]
    public void RosterEligible_QuietForMoreThanADay_IsOffTheRosterUnlessRunning()
    {
        DiscoveredAgent Row(string handle, long? at, bool current = false) =>
            new("codex", handle, handle, current, at);
        var window = AgentNames.RosterActiveWindowSeconds;

        Assert.Equal(24 * 60 * 60, window);
        Assert.True(AgentNames.RosterEligible(Row("fresh", Start - window), Start));
        Assert.False(AgentNames.RosterEligible(Row("stale", Start - window - 1), Start));
        Assert.True(AgentNames.RosterEligible(Row("running", Start - window - 1, true), Start));
        Assert.True(AgentNames.RosterEligible(Row("undated", null), Start));
        Assert.Equal(
            ["running", "new"],
            AgentNames
                .ForRoster(
                    [
                        Row("old", Start - 10),
                        Row("new", Start - 1),
                        Row("same", Start - 1),
                        Row("undated", null),
                        Row("running", Start - 100, true),
                    ],
                    2,
                    Start
                )
                .Select(a => a.Handle)
                .ToArray()
        );
        Assert.Equal(
            ["aaa"],
            AgentNames
                .ForRoster([Row("mmm", Start - 1), Row("aaa", Start - 1)], 1, Start)
                .Select(a => a.Handle)
                .ToArray()
        );
    }

    [Fact]
    public void PreferNewer_ActivityThenIndex_DecidesWhichRowWins()
    {
        Assert.True(AgentNames.PreferNewer(5, 0, 4, 9));
        Assert.False(AgentNames.PreferNewer(4, 9, 5, 0));
        Assert.True(AgentNames.PreferNewer(5, 0, null, 9));
        Assert.False(AgentNames.PreferNewer(null, 0, 5, 9));
        Assert.False(AgentNames.PreferNewer(5, 1, 5, 2));
        Assert.True(AgentNames.PreferNewer(null, 3, null, 2));
    }
}
