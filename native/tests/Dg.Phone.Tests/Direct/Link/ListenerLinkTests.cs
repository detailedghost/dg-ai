using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;
using System.Security.Cryptography;
using Dg.Phone.Direct;
using Dg.Phone.Direct.Link;
using Dg.Phone.Direct.Offer;
using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;
using Dg.Phone.Tests.Listener;
using Dg.Phone.Tests.Local;
using Dg.Phone.Tests.Receive;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Direct.Link;

public sealed class ListenerLinkTests : IAsyncLifetime
{
    private readonly SwitchPool _pool = new();
    private readonly LinkHost _a;
    private readonly LinkHost _b;
    private readonly List<IDisposable> _owned = [];

    public ListenerLinkTests()
    {
        _a = new LinkHost(_pool);
        _b = new LinkHost(_pool, address: "10.77.0.2");
    }

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private static readonly TimeSpan Confirm = TimeSpan.FromSeconds(2);

    public ValueTask InitializeAsync()
    {
        Assert.SkipUnless(DirectLinks.IsSupported, "no direct link on Windows");
        _a.Befriend(_b.Me, "bob");
        _b.Befriend(_a.Me, "alice");
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _a.DisposeAsync();
        await _b.DisposeAsync();
        foreach (var owned in _owned)
            owned.Dispose();
    }

    private async Task LinkedAsync()
    {
        _a.OptIn(_b.Me);
        _b.OptIn(_a.Me);
        await _a.StartAsync();
        await _b.StartAsync();
        await _a.UntilStateAsync(_b.Me, "live");
        await _b.UntilStateAsync(_a.Me, "live");
    }

    private static Person Low(bool wantLower, Person than)
    {
        while (true)
        {
            var person = Person.New();
            if (string.CompareOrdinal(person.Pub, than.Pub) < 0 == wantLower)
                return person;
        }
    }

    private static DirectBody Body(DirectOp op, string sid, string fp) =>
        new(op, sid, ListenerRig.Start + 300, fp, null, [Source]);

    private const string RawAddress = "10.77.0.9";

    private static DirectCandidate Source { get; } =
        new(DirectTransport.Tcp, DirectKind.Guess, new IPEndPoint(IPAddress.Parse(RawAddress), 9999));

    private LinkCertificate Certificate()
    {
        var certificate = LinkCertificate.Create(TimeProvider.System);
        _owned.Add(certificate);
        return certificate;
    }

    private static string NewSid() => Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(16));

    /// <summary>Starts A with a contact that has no listener, and answers the offer of A.</summary>
    private Task<(Person Peer, DirectBody Offer, LinkCertificate Certificate)> AnsweredAsync(
        bool isLower = true,
        params DirectCandidate[] candidates
    ) => AnsweredAsync(Low(isLower, _a.Me), candidates);

    private async Task<(Person Peer, DirectBody Offer, LinkCertificate Certificate)> AnsweredAsync(
        Person peer,
        params DirectCandidate[] candidates
    )
    {
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        await _a.StartAsync();
        var offer = await LinkWire.OfferAsync(_pool, _a.Me, peer);
        var certificate = Certificate();
        LinkWire.Send(
            _pool,
            peer,
            _a.Me,
            Body(DirectOp.Answer, offer.Sid, certificate.Fingerprint) with
            {
                Candidates = [Source, .. candidates],
            },
            ListenerRig.Start
        );
        await _a.UntilStateAsync(peer, "connecting");
        return (peer, offer, certificate);
    }

    private static async Task<Stream> DialAsync(DirectBody offer, string from = RawAddress) =>
        await LoopbackDial.DialAsync(IPAddress.Parse(from), offer.Candidates[0].Endpoint.Port, Token);

    private static Task<LinkStack> OpenAsync(
        Stream stream,
        DirectBody offer,
        LinkCertificate certificate,
        Person peer,
        Person listener,
        LinkRole role = LinkRole.Client
    ) =>
        LinkStack.OpenAsync(
            stream,
            role,
            offer.Fp,
            new LinkOptions
            {
                Identity = new LinkIdentity(peer.Pub, listener.Pub, offer.Sid),
                Certificate = certificate,
                Pipeline = new RecordingPipeline(),
                Keys = static () => [],
                Time = TimeProvider.System,
            },
            Token
        );

    [Fact]
    public async Task Run_BothSidesOptedIn_ReachLiveAndPassOneWrap()
    {
        await LinkedAsync();
        var wrap = Wraps.Chat(_a.Me, _b.Me.Pub, "over the link", ListenerRig.Start);

        var ack = await _a.Links.SendAsync(_b.Me.Npub, wrap, Confirm, Token);

        Assert.Equal(new PublishAck(true), ack);
        Assert.NotNull(_b.Rig.Db.GetMessage(wrap.Id!));
        Assert.DoesNotContain(_pool.Events, sent => sent.Id == wrap.Id);
        Assert.Equal([new LinkChange(_b.Me.Npub, LinkPhase.Live)], _a.Changes);
        await LinkHost.UntilAsync(() => _a.Network.Open + _b.Network.Open == 0, "closed ports");
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Run_OneSideCannotDial_ReachesLiveFromTheOtherSide(bool blocksA)
    {
        (blocksA ? _a : _b).Network.RefusesDials = true;

        await LinkedAsync();
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Run_OneSideCannotListen_ReachesLiveFromItsOwnDialAndIsNeverDialed(bool blocksA)
    {
        var (blocked, other) = blocksA ? (_a, _b) : (_b, _a);
        blocked.Network.RefusesListens = true;

        await LinkedAsync();

        Assert.Empty(other.Network.DialLog);
        Assert.NotEmpty(blocked.Network.DialLog);
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Run_OneSideDialFaultsWithAnIoError_ReachesLiveFromTheOtherSideAndFreesTheSlot(bool blocksA)
    {
        (blocksA ? _a : _b).Network.FaultsDials = true;

        await LinkedAsync();
        await _a.StopAsync();
        await _b.StopAsync();

        Assert.Equal(0, _a.Network.Open + _b.Network.Open);
    }

    [Fact]
    public async Task Run_OptedInPeer_IsKnownBeforeTheLiveSubscriptionOpens()
    {
        _a.OptIn(_b.Me);
        var known = false;
        _a.OnBuilt = links => known = links.IsOptedIn(_b.Me.Npub);

        await _a.StartAsync();

        Assert.True(known);
    }

    [Fact]
    public async Task Run_LocalPublish_UsesItsOwnPoolSoARelayResetOfTheSubscriptionCannotCutIt()
    {
        var publishPool = new SwitchPool();
        _a.PublishPool = publishPool;
        await _a.StartAsync();
        var to = TestKeys.New("publish-to");
        var wrap = TestKeys.Wrap(to, "hello", ListenerRig.Start);
        await using var client = await LiveClient.ConnectAsync(_a.Rig.Paths.PhoneRoot, Token);

        var reply = await client!.PublishAsync(wrap, NpubCodec.FromHex(to.Pub), [ListenerRig.RelayUrl], LocalProtocol.Full, 10_000, Token);

        Assert.True(reply!.Ok);
        Assert.Contains(publishPool.Events, e => e.Id == wrap.Id);
        Assert.DoesNotContain(_pool.Events, e => e.Id == wrap.Id);
    }

    [Fact]
    public async Task Run_LiveLink_IsReportedByTheLocalSocket()
    {
        await LinkedAsync();
        await using var client = await LiveClient.ConnectAsync(_a.Rig.Paths.PhoneRoot, Token);

        Assert.Equal([new LinkState(_b.Me.Npub, "live")], await client!.LinksAsync(Token));
    }

    [Fact]
    public async Task Run_NoOptInKey_BindsAndDialsNothingAndSendsNoOffer()
    {
        await _a.StartAsync();
        LinkWire.Send(_pool, _b.Me, _a.Me, Body(DirectOp.Offer, NewSid(), new string('a', 64)), ListenerRig.Start);
        _pool.Push(Wraps.Chat(_b.Me, _a.Me.Pub, "hello", ListenerRig.Start - 5));
        await LinkHost.UntilAsync(() => _a.Rows() == 1, "the row");
        _a.Tick();
        _a.Rig.Time.Advance(TimeSpan.FromMinutes(6));

        await _a.StopAsync();

        Assert.Equal(0, _a.Network.Listens);
        Assert.Equal(0, _a.Network.Dials);
        Assert.Empty(LinkWire.Bodies(_pool, _a.Me, _b.Me));
        Assert.Empty(_a.Links.States());
    }

    [Fact]
    public async Task Run_OnlyOneSideOptedIn_OtherSideIsSilentAndTheOfferEndsAsNoAnswer()
    {
        _a.OptIn(_b.Me);
        _a.Rig.Db.SetJson("presence", "false");
        _b.Rig.Db.SetJson("presence", "false");
        await _b.StartAsync();
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        await _a.UntilStateAsync(_b.Me, "offered");
        Assert.Equal(1, _a.Network.Open);

        _a.Rig.Time.Advance(TimeSpan.FromMinutes(5));

        await _a.UntilStateAsync(_b.Me, "no-answer");
        await LinkHost.UntilAsync(() => _a.Network.Open == 0, "closed ports");
        Assert.Equal(0, _b.Network.Listens);
        Assert.Equal(0, _b.Network.Dials);
        Assert.Empty(LinkWire.Bodies(_pool, _b.Me, _a.Me));
        Assert.Empty(_a.Changes);
    }

    [Fact]
    public async Task Run_NpubLeavesTheListWhileLive_ClosesBothSidesAtTheNextTick()
    {
        await LinkedAsync();
        _a.OptIn();

        _a.Tick();

        await LinkHost.UntilAsync(() => _a.Changes.Any(static c => c.Phase == LinkPhase.Closed), "the close change");
        await _b.UntilStateAsync(_a.Me, "closed");
        await LinkHost.UntilAsync(
            () => LinkWire.Bodies(_pool, _a.Me, _b.Me).Exists(static body => body.Op == DirectOp.Close),
            "the close"
        );
        await LinkHost.UntilAsync(() => _a.Network.Open == 0, "closed ports");
        Assert.Equal(LinkPhase.Closed, _a.Changes[^1].Phase);
        Assert.False(_a.Links.IsLive(_b.Me.Npub));
        Assert.Empty(_a.Links.States());
    }

    [Fact]
    public async Task Run_OfferEndsAsNoAnswer_IsOfferedAgainAfterTheBackoffAndNotBefore()
    {
        _a.OptIn(_b.Me);
        _a.Rig.Db.SetJson("presence", "false");
        _b.Rig.Db.SetJson("presence", "false");
        await _b.StartAsync();
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        int Offers() => LinkWire.Bodies(_pool, _a.Me, _b.Me).Count(static b => b.Op == DirectOp.Offer);
        _a.Rig.Time.Advance(LinkAttempt.OfferLife);
        await _a.UntilStateAsync(_b.Me, "no-answer");
        Assert.Equal(1, Offers());

        _a.Tick();
        await Task.Delay(150, Token);
        Assert.Equal(1, Offers());

        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();

        await LinkHost.UntilAsync(() => Offers() == 2, "the second offer");
        await _a.UntilStateAsync(_b.Me, "offered");
    }

    [Theory]
    [InlineData(1, 10)]
    [InlineData(2, 20)]
    [InlineData(3, 40)]
    [InlineData(6, 300)]
    [InlineData(40, 300)]
    public void RetryDelay_FailuresGrow_DoubleAndStopAtTheCap(int failures, int seconds) =>
        Assert.Equal(TimeSpan.FromSeconds(seconds), DirectLinks.RetryDelay(failures));

    [Fact]
    public async Task Run_NpubAddedToTheList_IsOfferedAtTheNextTick()
    {
        await _a.StartAsync();
        await _b.StartAsync();
        _a.OptIn(_b.Me);
        _b.OptIn(_a.Me);

        _b.Tick();
        await LinkWire.OfferAsync(_pool, _b.Me, _a.Me);
        _a.Tick();

        await _a.UntilStateAsync(_b.Me, "live");
        await _b.UntilStateAsync(_a.Me, "live");
    }

    [Fact]
    public async Task Run_PeerStops_IsResetAndANewOfferLinksAgain()
    {
        _a.Rig.Db.SetJson("presence", "false");
        _b.Rig.Db.SetJson("presence", "false");
        await LinkedAsync();
        await _b.StopAsync();
        await _a.UntilStateAsync(_b.Me, "reset");
        Assert.Equal(
            new PublishAck(false, LinkStack.Closed),
            await _a.Links.SendAsync(_b.Me.Npub, LinkRig.Wrap(_b.Me.Key(), "x"), Confirm, Token)
        );
        await using var again = new LinkHost(_pool, _b.Me, "10.77.0.2");
        again.Rig.Time.Advance(TimeSpan.FromSeconds(RateWindow.MinuteCap));
        again.Befriend(_a.Me, "alice");
        again.OptIn(_a.Me);

        await again.StartAsync();

        await again.UntilStateAsync(_a.Me, "live");
        await _a.UntilStateAsync(_b.Me, "live");
    }

    [Fact]
    public async Task Run_SameWrapOnASecondLink_AddsNoRowAndStartsNoWork()
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        var wrap = Wraps.Chat(peer, _a.Me.Pub, "once", ListenerRig.Start);
        var first = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
        await _a.UntilStateAsync(peer, "live");
        Assert.True((await first.SendAsync(wrap, Confirm, Token)).Accepted);
        await first.DisposeAsync();
        await _a.UntilStateAsync(peer, "reset");
        DeleteRow(wrap.Id!);

        _a.Links.Offer(peer.Npub);
        await LinkHost.UntilAsync(
            () => LinkWire.Bodies(_pool, _a.Me, peer).Count(static b => b.Op == DirectOp.Offer) > 1,
            "the second offer"
        );
        var next = LinkWire.Bodies(_pool, _a.Me, peer)[^1];
        LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Answer, next.Sid, certificate.Fingerprint), ListenerRig.Start);
        await using var second = await OpenAsync(await DialAsync(next), next, certificate, peer, _a.Me);

        Assert.False((await second.SendAsync(wrap, Confirm, Token)).Accepted);
        Assert.Null(_a.Rig.Db.GetMessage(wrap.Id!));
    }

    [Fact]
    public async Task Run_WrapFromARelayThenOnTheLink_IsNotAdmittedAgain()
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        var wrap = Wraps.Chat(peer, _a.Me.Pub, "once", ListenerRig.Start);
        _pool.Push(wrap);
        await LinkHost.UntilAsync(() => _a.Rig.Db.GetMessage(wrap.Id!) is not null, "the row");
        DeleteRow(wrap.Id!);
        await using var link = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);

        Assert.False((await link.SendAsync(wrap, Confirm, Token)).Accepted);
        Assert.Null(_a.Rig.Db.GetMessage(wrap.Id!));
    }

    [Fact]
    public async Task Run_WrapOnTheLinkThenFromARelay_IsNotAdmittedAgain()
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        var wrap = Wraps.Chat(peer, _a.Me.Pub, "once", ListenerRig.Start);
        await using var link = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
        Assert.True((await link.SendAsync(wrap, Confirm, Token)).Accepted);
        DeleteRow(wrap.Id!);

        _pool.Push(wrap);
        _pool.Push(Wraps.Chat(peer, _a.Me.Pub, "next", ListenerRig.Start));

        Assert.Equal(1, _a.Rows());
        Assert.Null(_a.Rig.Db.GetMessage(wrap.Id!));
    }

    [Fact]
    public async Task Run_WrapOnTheLinkThenFromARelayAfterTheLastOptOut_IsNotAdmittedAgain()
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        var wrap = Wraps.Chat(peer, _a.Me.Pub, "once", ListenerRig.Start);
        await using var link = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
        Assert.True((await link.SendAsync(wrap, Confirm, Token)).Accepted);
        DeleteRow(wrap.Id!);
        _a.OptIn();
        _a.Tick();
        await LinkHost.UntilAsync(() => _a.Links.States().Count == 0, "the opt-out");

        _pool.Push(wrap);
        _pool.Push(Wraps.Chat(peer, _a.Me.Pub, "next", ListenerRig.Start));

        Assert.Equal(1, _a.Rows());
        Assert.Null(_a.Rig.Db.GetMessage(wrap.Id!));
    }

    [Fact]
    public async Task Run_WrapFromARelayBeforeTheFirstOptInThenOnTheLink_IsNotAdmittedAgain()
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        await _a.StartAsync();
        var wrap = Wraps.Chat(peer, _a.Me.Pub, "once", ListenerRig.Start);
        _pool.Push(wrap);
        await LinkHost.UntilAsync(() => _a.Rig.Db.GetMessage(wrap.Id!) is not null, "the row");
        DeleteRow(wrap.Id!);
        _a.OptIn(peer);
        _a.Tick();
        var offer = await LinkWire.OfferAsync(_pool, _a.Me, peer);
        var certificate = Certificate();
        LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Answer, offer.Sid, certificate.Fingerprint), ListenerRig.Start + 5);
        await _a.UntilStateAsync(peer, "connecting");
        await using var link = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);

        Assert.False((await link.SendAsync(wrap, Confirm, Token)).Accepted);
        Assert.Null(_a.Rig.Db.GetMessage(wrap.Id!));
    }

    private void DeleteRow(string id) =>
        PhoneDbHarness.Seed(_a.Rig.Db, "DELETE FROM messages WHERE id = $id", ("$id", id));

    [Fact]
    public async Task Run_WrapFromRelayCatchUpThenOnTheLink_IsNotAdmittedAgain()
    {
        var peer = Low(wantLower: true, _a.Me);
        var wrap = Wraps.Chat(peer, _a.Me.Pub, "early", ListenerRig.Start - 60);
        _pool.Push(wrap);
        var (_, offer, certificate) = await AnsweredAsync(peer);
        Assert.NotNull(_a.Rig.Db.GetMessage(wrap.Id!));
        DeleteRow(wrap.Id!);
        await using var link = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);

        Assert.False((await link.SendAsync(wrap, Confirm, Token)).Accepted);
        Assert.Null(_a.Rig.Db.GetMessage(wrap.Id!));
    }

    [Fact]
    public async Task Run_ContactForwardsTheOfferOfOneMachineToAnother_NeitherIsLive()
    {
        Person[] people = [Person.New(), Person.New(), Person.New()];
        Array.Sort(people, static (left, right) => string.CompareOrdinal(left.Pub, right.Pub));
        var relay = people[1];
        await using var low = new LinkHost(_pool, people[0], "10.77.0.3");
        await using var high = new LinkHost(_pool, people[2], "10.77.0.4");
        foreach (var host in (LinkHost[])[low, high])
        {
            host.Befriend(relay, "relay");
            host.OptIn(relay);
            await host.StartAsync();
        }
        var offer = await LinkWire.OfferAsync(_pool, low.Me, relay);

        LinkWire.Send(_pool, relay, high.Me, offer, ListenerRig.Start);
        DirectBody? answer = null;
        await LinkHost.UntilAsync(
            () => (answer = LinkWire.Bodies(_pool, high.Me, relay).Find(static b => b.Op == DirectOp.Answer)) is not null,
            "the answer"
        );
        LinkWire.Send(_pool, relay, low.Me, answer!, ListenerRig.Start);
        await LinkHost.UntilAsync(() => low.Network.Dials > 0, "a dial");
        await Task.Delay(500, Token);

        Assert.Empty(low.Changes);
        Assert.Empty(high.Changes);
        Assert.False(low.Links.IsLive(relay.Npub));
        Assert.False(high.Links.IsLive(relay.Npub));
    }

    [Fact]
    public async Task Run_SilentSocketsFromUnknownAddresses_DoNotBlockThePeer()
    {
        var (peer, offer, certificate) = await AnsweredAsync(isLower: false);
        List<Stream> silent = [];
        for (var i = 0; i < 3; i++)
            silent.Add(await DialAsync(offer, from: "10.77.0.66"));
        await Task.Delay(100, Token);

        await using var link = await OpenAsync(
                await DialAsync(offer),
                offer,
                certificate,
                peer,
                _a.Me,
                LinkRole.Server
            )
            .WaitAsync(TimeSpan.FromSeconds(4), Token);

        await _a.UntilStateAsync(peer, "live");
        foreach (var stream in silent)
            await stream.DisposeAsync();
    }

    [Theory]
    [InlineData("10.78.0.9")]
    [InlineData("fd12::9")]
    [InlineData("::ffff:10.78.0.9")]
    public async Task Run_PeerWithSeveralInterfaces_IsAcceptedFromEachAddress(string source)
    {
        var (peer, offer, certificate) = await AnsweredAsync(
            isLower: true,
            new DirectCandidate(DirectTransport.Tcp, DirectKind.Guess, new IPEndPoint(IPAddress.Parse("10.78.0.9"), 9999)),
            new DirectCandidate(DirectTransport.Tcp, DirectKind.Guess, new IPEndPoint(IPAddress.Parse("fd12::9"), 9999))
        );

        await using var link = await OpenAsync(await DialAsync(offer, source), offer, certificate, peer, _a.Me);

        await _a.UntilStateAsync(peer, "live");
    }

    [Fact]
    public async Task Run_OneAcceptFails_ThePortStillAccepts()
    {
        _a.Network.FailNextAccept();
        var (peer, offer, certificate) = await AnsweredAsync();

        var open = OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
        for (var i = 0; i < 40 && !open.IsCompleted; i++)
        {
            _a.Rig.Time.Advance(TimeSpan.FromMilliseconds(100));
            await Task.Delay(25, Token);
        }

        await using var link = await open.WaitAsync(TimeSpan.FromSeconds(1), Token);
        await _a.UntilStateAsync(peer, "live");
    }

    [Fact]
    public async Task Run_PeerNamesOwnAndLowPortTargets_DialsOnlyTheRealTargetAFewTimes()
    {
        static DirectCandidate Lan(string address, int port) =>
            new(DirectTransport.Tcp, DirectKind.Lan, new IPEndPoint(IPAddress.Parse(address), port));
        _a.Network.RefusesDials = true;
        await AnsweredAsync(
            isLower: true,
            Lan("10.77.0.1", 9000),
            Lan(RawAddress, 22),
            Lan(RawAddress, 1023),
            Lan(RawAddress, 9000),
            Lan(RawAddress, 9000)
        );

        for (var i = 0; i < 20; i++)
        {
            _a.Rig.Time.Advance(LinkAttempt.DialGap);
            await Task.Delay(10, Token);
        }

        Assert.Equal(
            [.. Enumerable.Repeat(new IPEndPoint(IPAddress.Parse(RawAddress), 9000), LinkAttempt.DialsPerTarget)],
            _a.Network.DialLog
        );
    }

    [Theory]
    [InlineData(true)]
    [InlineData(false)]
    public async Task Run_ThreeCandidatesStallBeforeTls_TheFourthStillReachesLive(bool isPeerLower)
    {
        static TcpListener Listener()
        {
            var listener = new TcpListener(IPAddress.Loopback, 0);
            listener.Start();
            return listener;
        }
        List<TcpListener> listeners = [.. Enumerable.Range(0, 4).Select(static _ => Listener())];
        _owned.AddRange(listeners);
        var (peer, offer, certificate) = await AnsweredAsync(
            isPeerLower,
            [
                .. listeners.Select(static listener => new DirectCandidate(
                    DirectTransport.Tcp,
                    DirectKind.Lan,
                    new IPEndPoint(IPAddress.Parse(RawAddress), ((IPEndPoint)listener.LocalEndpoint).Port)
                )),
            ]
        );

        using var limit = CancellationTokenSource.CreateLinkedTokenSource(Token);
        limit.CancelAfter(TimeSpan.FromSeconds(10));
        var socket = await listeners[3].AcceptSocketAsync(limit.Token);
        await using var link = await OpenAsync(
            new NetworkStream(socket, ownsSocket: true),
            offer,
            certificate,
            peer,
            _a.Me,
            isPeerLower ? LinkRole.Client : LinkRole.Server
        );

        await _a.UntilStateAsync(peer, "live");
    }

    [Theory]
    [InlineData("rejected")]
    [InlineData("fault")]
    public async Task Run_NoRelayTakesTheOffer_FreesTheSlotAndOffersAgainAfterTheBackoff(string outcome)
    {
        _pool.Refuses = () =>
            outcome == "fault" ? throw new IOException("no relay") : new PublishAck(false, "blocked: kind");
        _a.OptIn(_b.Me);

        await _a.StartAsync();

        await _a.UntilStateAsync(_b.Me, "no-answer");
        await LinkHost.UntilAsync(() => _a.Network.Open == 0, "closed ports");
        _pool.Refuses = null;
        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();
        await _a.UntilStateAsync(_b.Me, "offered");
    }

    [Fact]
    public async Task Run_NoRelayConfirmsTheOffer_KeepsItOpen()
    {
        _pool.Refuses = static () => new PublishAck(false, "publish timed out");
        _a.OptIn(_b.Me);

        await _a.StartAsync();
        await _a.UntilStateAsync(_b.Me, "offered");
        await Task.Delay(200, Token);

        Assert.Equal("offered", _a.StateOf(_b.Me));
    }

    [Fact]
    public async Task Run_OldAnswerWhileEachLinkSlotIsTaken_KeepsTheOpenOffer()
    {
        List<Person> peers = [.. Enumerable.Range(0, 9).Select(static _ => Person.New())];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        _a.OptIn([.. peers]);
        await _a.StartAsync();
        var waiting = await LinkWire.OfferAsync(_pool, _a.Me, peers[8]);
        foreach (var peer in peers[..8])
        {
            var offer = await LinkWire.OfferAsync(_pool, _a.Me, peer);
            LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Answer, offer.Sid, Certificate().Fingerprint), ListenerRig.Start);
            await _a.UntilStateAsync(peer, "connecting");
        }

        LinkWire.Send(_pool, peers[8], _a.Me, Body(DirectOp.Answer, NewSid(), Certificate().Fingerprint), ListenerRig.Start);
        await Task.Delay(200, Token);
        _a.Rig.Time.Advance(LinkAttempt.ConnectWindow);
        await _a.UntilStateAsync(peers[7], "unreachable");
        _a.Tick();
        await Task.Delay(200, Token);

        Assert.Equal([waiting.Sid], LinkWire.Bodies(_pool, _a.Me, peers[8]).Select(static body => body.Sid));
        Assert.Equal("offered", _a.StateOf(peers[8]));
    }

    [Fact]
    public async Task Run_PeerClosesAfterManyAnswers_TheCloseStillCounts()
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        for (var i = 0; i < RateWindow.MinuteCap; i++)
            LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Answer, NewSid(), certificate.Fingerprint), ListenerRig.Start);

        LinkWire.Send(
            _pool,
            peer,
            _a.Me,
            Body(DirectOp.Close, offer.Sid, certificate.Fingerprint) with { Candidates = [] },
            ListenerRig.Start
        );

        await _a.UntilStateAsync(peer, "closed");
    }

    [Fact]
    public async Task Run_PeerClosesAfterItsAnswerFoundNoSlot_IsNotOfferedAgain()
    {
        List<Person> peers = [.. Enumerable.Range(0, 9).Select(static _ => Person.New())];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        _a.OptIn([.. peers]);
        await _a.StartAsync();
        List<DirectBody> offers = [];
        foreach (var peer in peers)
            offers.Add(await LinkWire.OfferAsync(_pool, _a.Me, peer));
        foreach (var (peer, offer) in peers.Zip(offers))
        {
            LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Answer, offer.Sid, Certificate().Fingerprint), ListenerRig.Start);
            await _a.UntilStateAsync(peer, peer == peers[8] ? "closed" : "connecting");
        }

        LinkWire.Send(
            _pool,
            peers[8],
            _a.Me,
            Body(DirectOp.Close, offers[8].Sid, Certificate().Fingerprint) with { Candidates = [] },
            ListenerRig.Start
        );
        await Task.Delay(200, Token);
        _a.Rig.Time.Advance(LinkAttempt.ConnectWindow);
        await _a.UntilStateAsync(peers[7], "unreachable");
        _a.Tick();
        await Task.Delay(300, Token);

        Assert.Equal("closed", _a.StateOf(peers[8]));
        Assert.Single(LinkWire.Bodies(_pool, _a.Me, peers[8]), static body => body.Op == DirectOp.Offer);
    }

    [Theory]
    [InlineData("unreachable")]
    [InlineData("reset")]
    public async Task Run_NpubLeavesTheListDuringTheBackoff_ThePeerGetsAClose(string phase)
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        if (phase == "reset")
        {
            var stack = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
            await _a.UntilStateAsync(peer, "live");
            await stack.DisposeAsync();
        }
        else
        {
            _a.Rig.Time.Advance(LinkAttempt.ConnectWindow);
        }
        await _a.UntilStateAsync(peer, phase);

        _a.OptIn();
        _a.Tick();

        await LinkHost.UntilAsync(
            () => LinkWire.Bodies(_pool, _a.Me, peer).Exists(body => body.Op == DirectOp.Close && body.Sid == offer.Sid),
            "the close"
        );
        Assert.Empty(_a.Links.States());
        Assert.Equal(0, _a.Network.Open);
    }

    [Theory]
    [InlineData("live", false)]
    [InlineData("live", true)]
    [InlineData("reset", false)]
    public async Task Run_ContactMovesToAnotherRelayBeforeTheOptOut_TheCloseGoesToTheNewRelay(
        string phase,
        bool isRemoved
    )
    {
        const string moved = "wss://other.example";
        var (peer, offer, certificate) = await AnsweredAsync();
        await using var stack = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
        await _a.UntilStateAsync(peer, "live");
        if (phase == "reset")
        {
            await stack.DisposeAsync();
            await _a.UntilStateAsync(peer, phase);
        }
        var contact = PhoneStore.FindContactByNpub(_a.Rig.Db, peer.Npub)!;
        PhoneStore.AddContact(_a.Rig.Db, contact with { Relays = [moved] });
        PhoneStore.BumpAdmissionEpoch(_a.Rig.Db);
        if (isRemoved)
        {
            _a.Links.Refresh();
            await Task.Delay(200, Token);
            PhoneStore.RemoveContact(_a.Rig.Db, "raw");
        }
        else
        {
            _a.OptIn();
        }

        _a.Links.Refresh();

        await LinkHost.UntilAsync(
            () => LinkWire.Bodies(_pool, _a.Me, peer).Exists(body => body.Op == DirectOp.Close && body.Sid == offer.Sid),
            "the close"
        );
        Assert.Equal([moved], _pool.LastRelays);
    }

    private void ReplaceExtraKey()
    {
        _a.Rig.Keys.Set("extra", Person.New().Secret);
        PhoneDbHarness.Seed(_a.Rig.Db, "UPDATE keys SET nsec = 'replaced' WHERE id = 'extra'");
    }

    [Fact]
    public async Task Run_NpubLeavesTheListAfterItsKeyIsGone_SendsNoClose()
    {
        PhoneDbHarness.SeedKey(_a.Rig.Db, "extra", ListenerRig.Start);
        var extra = Person.New();
        _a.Rig.Keys.Set("extra", extra.Secret);
        PhoneStore.SetContactKeyId(_a.Rig.Db, _b.Me.Npub, "extra");
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, extra, _b.Me);
        _a.Rig.Time.Advance(LinkAttempt.OfferLife);
        await _a.UntilStateAsync(_b.Me, "no-answer");

        ReplaceExtraKey();
        _a.Tick();
        await Task.Delay(200, Token);
        _a.OptIn();
        _a.Tick();
        await LinkHost.UntilAsync(() => _a.Links.States().Count == 0, "the opt-out");
        await Task.Delay(200, Token);

        Assert.DoesNotContain(LinkWire.Bodies(_pool, extra, _b.Me), static body => body.Op == DirectOp.Close);
    }

    [Theory]
    [InlineData("unreachable")]
    [InlineData("reset")]
    public async Task Run_PeerClosesAnotherSidDuringAnAttempt_IsNotOfferedAgainUntilThePeerOffers(string phase)
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        var close = Body(DirectOp.Close, NewSid(), certificate.Fingerprint) with { Candidates = [] };
        if (phase == "reset")
        {
            var stack = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
            await _a.UntilStateAsync(peer, "live");
            LinkWire.Send(_pool, peer, _a.Me, close, ListenerRig.Start);
            await Task.Delay(200, Token);
            Assert.Equal("live", _a.StateOf(peer));
            await stack.DisposeAsync();
        }
        else
        {
            LinkWire.Send(_pool, peer, _a.Me, close, ListenerRig.Start);
            await Task.Delay(200, Token);
            Assert.Equal("connecting", _a.StateOf(peer));
            _a.Rig.Time.Advance(LinkAttempt.ConnectWindow);
        }
        await _a.UntilStateAsync(peer, phase);

        PhoneStore.BumpAdmissionEpoch(_a.Rig.Db);
        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();
        _a.Links.Offer(peer.Npub);
        await Task.Delay(300, Token);
        Assert.Single(LinkWire.Bodies(_pool, _a.Me, peer), static body => body.Op == DirectOp.Offer);

        LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Offer, NewSid(), certificate.Fingerprint), ListenerRig.Start + 20);
        await _a.UntilStateAsync(peer, "connecting");
    }

    [Fact]
    public async Task Offer_AnOfferIsOpen_KeepsItsSid()
    {
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        var offer = await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);

        _a.Links.Offer(_b.Me.Npub);
        await Task.Delay(200, Token);

        Assert.Equal([offer.Sid], LinkWire.Bodies(_pool, _a.Me, _b.Me).Select(static body => body.Sid));
        Assert.Equal("offered", _a.StateOf(_b.Me));
    }

    [Fact]
    public async Task Run_CloseArrivesAfterTheRetryStarted_IsNotOfferedAgain()
    {
        _a.Rig.Db.SetJson("presence", "false");
        _b.Rig.Db.SetJson("presence", "false");
        await LinkedAsync();
        var sid = LinkWire.Bodies(_pool, _a.Me, _b.Me)[^1].Sid;
        await _b.StopAsync();
        await _a.UntilStateAsync(_b.Me, "reset");
        int Offers() => LinkWire.Bodies(_pool, _a.Me, _b.Me).Count(static body => body.Op == DirectOp.Offer);
        var before = Offers();
        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();
        await LinkHost.UntilAsync(() => Offers() == before + 1, "the retry offer");
        await _a.UntilStateAsync(_b.Me, "offered");
        var close = Body(DirectOp.Close, sid, Certificate().Fingerprint) with
        {
            Candidates = [],
            Exp = ListenerRig.Start + 620,
        };

        LinkWire.Send(_pool, _b.Me, _a.Me, close, ListenerRig.Start);
        await _a.UntilStateAsync(_b.Me, "closed");
        var sent = LinkWire.Bodies(_pool, _a.Me, _b.Me).Count;
        _a.Rig.Time.Advance(DirectLinks.RetryCap);
        _a.Tick();
        await Task.Delay(300, Token);

        Assert.Equal(sent, LinkWire.Bodies(_pool, _a.Me, _b.Me).Count);
        Assert.Equal("closed", _a.StateOf(_b.Me));
    }

    [Fact]
    public async Task Run_AdmissionChangesWhileAnOfferIsOpen_KeepsTheOfferUntilItsContactChanges()
    {
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        int Offers() => LinkWire.Bodies(_pool, _a.Me, _b.Me).Count(static body => body.Op == DirectOp.Offer);

        _a.Befriend(Person.New(), "carol");
        _a.Tick();
        await Task.Delay(200, Token);
        Assert.Equal(1, Offers());

        var contact = PhoneStore.FindContactByNpub(_a.Rig.Db, _b.Me.Npub)!;
        PhoneStore.AddContact(_a.Rig.Db, contact with { Relays = ["wss://other.example"] });
        PhoneStore.BumpAdmissionEpoch(_a.Rig.Db);
        _a.Tick();

        await LinkHost.UntilAsync(() => Offers() == 2, "an offer to the new relay");
    }

    [Fact]
    public async Task Run_ContactMovesToAnotherOwnKeyWhileAnOfferIsOpen_IsOfferedWithTheNewKey()
    {
        PhoneDbHarness.SeedKey(_a.Rig.Db, "extra", ListenerRig.Start);
        var extra = Person.New();
        _a.Rig.Keys.Set("extra", extra.Secret);
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);

        PhoneStore.SetContactKeyId(_a.Rig.Db, _b.Me.Npub, "extra");
        _a.Tick();

        await LinkWire.OfferAsync(_pool, extra, _b.Me);
    }

    private void MoveToRelay(Person peer, string relay)
    {
        var contact = PhoneStore.FindContactByNpub(_a.Rig.Db, peer.Npub)!;
        PhoneStore.AddContact(_a.Rig.Db, contact with { Relays = [relay] });
    }

    [Fact]
    public async Task Refresh_ContactMovesAtTheOfferLimit_EndsTheOldOfferAndOffersLater()
    {
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        List<DirectBody> Offers() => LinkWire.Bodies(_pool, _a.Me, _b.Me);
        await LinkHost.UntilAsync(() => Offers().Count == 1, "the first offer");
        for (var sent = 2; sent <= RateWindow.MinuteCap; sent++)
        {
            MoveToRelay(_b.Me, $"wss://relay-{sent}.example");
            _a.Links.Refresh();
            await LinkHost.UntilAsync(() => Offers().Count == sent, $"offer {sent}");
        }

        MoveToRelay(_b.Me, "wss://last.example");
        _a.Links.Refresh();
        await _a.UntilStateAsync(_b.Me, "no-answer");
        LinkWire.Send(_pool, _b.Me, _a.Me, Body(DirectOp.Answer, Offers()[^1].Sid, Certificate().Fingerprint), ListenerRig.Start);
        await Task.Delay(200, Token);
        Assert.Equal("no-answer", _a.StateOf(_b.Me));

        _a.Rig.Time.Advance(TimeSpan.FromMinutes(1));
        _a.Links.Refresh();
        await LinkHost.UntilAsync(() => Offers().Count == RateWindow.MinuteCap + 1, "the offer to the last relay");
    }

    [Fact]
    public async Task Run_AnswerArrivesAfterTheContactMovedAndBeforeTheRefresh_IsIgnored()
    {
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        var offer = await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        MoveToRelay(_b.Me, "wss://other.example");

        LinkWire.Send(_pool, _b.Me, _a.Me, Body(DirectOp.Answer, offer.Sid, Certificate().Fingerprint), ListenerRig.Start);

        await _a.UntilStateAsync(_b.Me, "no-answer");
    }

    [Fact]
    public async Task Run_CrossingOfferToAnotherOwnKey_TheAnswerToTheReplacementCounts()
    {
        PhoneDbHarness.SeedKey(_a.Rig.Db, "extra", ListenerRig.Start);
        var extra = Low(wantLower: true, _b.Me);
        _a.Rig.Keys.Set("extra", extra.Secret);
        _a.OptIn(_b.Me);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        LinkWire.Send(_pool, _b.Me, extra, Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint), ListenerRig.Start);
        var replacement = await LinkWire.OfferAsync(_pool, extra, _b.Me);
        PhoneStore.BumpAdmissionEpoch(_a.Rig.Db);
        _a.Links.Refresh();
        _a.Links.Offer(_b.Me.Npub);

        LinkWire.Send(_pool, _b.Me, extra, Body(DirectOp.Answer, replacement.Sid, Certificate().Fingerprint), ListenerRig.Start);

        await _a.UntilStateAsync(_b.Me, "connecting");
    }

    [Fact]
    public async Task Run_OptOutAndOptInWithinOneSecond_LinksAgain()
    {
        await LinkedAsync();
        _a.OptIn();
        _a.Links.Refresh();
        await _b.UntilStateAsync(_a.Me, "closed");

        _a.OptIn(_b.Me);
        _a.Links.Refresh();

        await _a.UntilStateAsync(_b.Me, "live");
        await _b.UntilStateAsync(_a.Me, "live");
    }

    [Fact]
    public async Task Refresh_OptOutWhileTheRelayIsSlow_SendsNoOfferAfterTheClose()
    {
        const string slow = "wss://slow.example";
        var contact = PhoneStore.FindContactByNpub(_a.Rig.Db, _b.Me.Npub)!;
        PhoneStore.AddContact(_a.Rig.Db, contact with { Relays = [slow] });
        var ready = new TaskCompletionSource();
        _pool.Slow = new() { [slow] = ready.Task };
        _a.OptIn(_b.Me);
        await using var links = LinksWithNoTicks(() => [_a.Me.Key()]);
        links.Refresh();
        await LinkHost.UntilAsync(() => Volatile.Read(ref _pool.Waiting) == 1, "the slow relay");

        _pool.Slow = [];
        _a.OptIn();
        links.Refresh();
        await LinkHost.UntilAsync(
            () => LinkWire.Bodies(_pool, _a.Me, _b.Me).Exists(static body => body.Op == DirectOp.Close),
            "the close"
        );
        ready.SetResult();
        await Task.Delay(200, Token);

        Assert.DoesNotContain(LinkWire.Bodies(_pool, _a.Me, _b.Me), static body => body.Op == DirectOp.Offer);
    }

    [Fact]
    public async Task Refresh_OptedOutContactWhoseLastOfferExpired_IsForgotten()
    {
        _a.OptIn(_b.Me);
        await using var links = LinksWithNoTicks(() => [_a.Me.Key()]);
        links.Refresh();
        await LinkHost.UntilAsync(() => links.States().Count == 1, "the offer");
        _a.OptIn();
        links.Refresh();
        await LinkHost.UntilAsync(() => links.States().Count == 0, "the opt-out");
        await Task.Delay(200, Token);
        Assert.Equal(1, links.EntryCount);

        _a.Rig.Time.Advance(LinkAttempt.OfferLife);
        links.Refresh();

        await LinkHost.UntilAsync(() => links.EntryCount == 0, "the removal");
    }

    /// <summary>The links of A with no listener, so only the test starts a refresh.</summary>
    private DirectLinks LinksWithNoTicks(Func<IReadOnlyList<KeyEntry>> keys) =>
        new(
            new DirectLinksOptions
            {
                Db = _a.Rig.Db,
                Pool = _pool,
                Pipeline = static () => new RecordingPipeline(),
                Keys = keys,
                Network = _a.Network,
                ConfirmMs = 1000,
                Time = _a.Rig.Time,
                Log = static _ => { },
            }
        );

    [Fact]
    public async Task Refresh_EachOfferSlotIsTaken_ReadsNoKeyForTheWaitingPeers()
    {
        List<Person> peers = [.. Enumerable.Range(0, 40).Select(static _ => Person.New())];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        _a.OptIn([.. peers]);
        var reads = 0;
        await using var links = LinksWithNoTicks(() =>
        {
            Interlocked.Increment(ref reads);
            return [_a.Me.Key()];
        });
        links.Refresh();
        await LinkHost.UntilAsync(() => links.States().Count == DirectLinks.MaxOffers, "the first offers");
        await Task.Delay(200, Token);
        Interlocked.Exchange(ref reads, 0);

        links.Refresh();
        await LinkHost.UntilAsync(() => Volatile.Read(ref reads) >= DirectLinks.MaxOffers, "the second pass");
        await Task.Delay(200, Token);

        Assert.Equal(DirectLinks.MaxOffers, Volatile.Read(ref reads));
    }

    [Fact]
    public async Task Run_ContactOffersForManyMinutes_AnswersThirtyInOneHour()
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, peer);
        int Answers() =>
            LinkWire.Bodies(_pool, _a.Me, peer).Count(static b => b.Op == DirectOp.Answer);
        for (var minute = 0; minute < 5; minute++)
        {
            var now = ListenerRig.Start + minute * 60;
            for (var i = 0; i < RateWindow.MinuteCap; i++)
            {
                LinkWire.Send(
                    _pool,
                    peer,
                    _a.Me,
                    Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint) with { Exp = now + 400 + i },
                    now
                );
                var expected = Math.Min(RateWindow.HourCap, minute * RateWindow.MinuteCap + i + 1);
                await LinkHost.UntilAsync(() => Answers() >= expected, $"{expected} answers");
            }
            _a.Rig.Time.Advance(TimeSpan.FromMinutes(1));
            await Task.Delay(50, Token);
        }

        await Task.Delay(100, Token);
        Assert.Equal(RateWindow.HourCap, Answers());
    }

    [Fact]
    public async Task Run_RemovedContactRingsAgain_StaysOptedOut()
    {
        await _a.StartAsync();
        _a.OptIn(_b.Me);
        PhoneStore.RemoveContact(_a.Rig.Db, "bob");
        _a.Tick();

        _a.Befriend(_b.Me, "bob");
        _a.Tick();
        await Task.Delay(200, Token);

        Assert.Equal(0, _a.Network.Listens);
        Assert.Empty(LinkWire.Bodies(_pool, _a.Me, _b.Me));
    }

    /// <summary>Starts A with several contacts that have no listener, and answers each offer.</summary>
    private async Task<List<(Person Peer, DirectBody Offer, LinkCertificate Certificate)>> AnsweredByAsync(int count)
    {
        List<Person> peers = [.. Enumerable.Range(0, count).Select(_ => Low(wantLower: true, _a.Me))];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        _a.OptIn([.. peers]);
        await _a.StartAsync();
        List<(Person, DirectBody, LinkCertificate)> answered = [];
        foreach (var peer in peers)
        {
            var offer = await LinkWire.OfferAsync(_pool, _a.Me, peer);
            var certificate = Certificate();
            LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Answer, offer.Sid, certificate.Fingerprint), ListenerRig.Start);
            await _a.UntilStateAsync(peer, "connecting");
            answered.Add((peer, offer, certificate));
        }
        return answered;
    }

    /// <summary>Proves that the listener ends the last socket while it still holds each earlier one.</summary>
    private async Task OnlyTheLastIsRefusedAsync(IReadOnlyList<Stream> held, Func<Task<Stream>> dialLast)
    {
        Task<int>[] heldReads = [.. held.Select(ReadToEndAsync)];
        await LinkHost.UntilAsync(() => _a.Network.AcceptCalls == _a.Network.Open + held.Count, "a decision on each earlier socket");
        await Task.Delay(300, Token);
        Assert.DoesNotContain(heldReads, static read => read.IsCompleted);

        await using var last = await dialLast();
        var lastRead = ReadToEndAsync(last);
        await LinkHost.UntilAsync(() => lastRead.IsCompleted, "the end of the last socket");

        Assert.Equal(0, await lastRead);
        Assert.DoesNotContain(heldReads, static read => read.IsCompleted);
    }

    [Fact]
    public async Task Run_ThirdSocketBeforeTlsOnOneLink_IsRefused()
    {
        var (_, offer, _) = await AnsweredAsync();
        await using var first = await DialAsync(offer);
        await using var second = await DialAsync(offer);

        await OnlyTheLastIsRefusedAsync([first, second], () => DialAsync(offer));
    }

    [Fact]
    public async Task Run_NinthSocketBeforeTls_IsRefused()
    {
        var answered = await AnsweredByAsync(5);
        List<Stream> held = [];
        try
        {
            foreach (var (_, offer, _) in answered[..4])
            {
                held.Add(await DialAsync(offer));
                held.Add(await DialAsync(offer));
            }

            Assert.Equal(8, held.Count);
            await OnlyTheLastIsRefusedAsync(held, () => DialAsync(answered[4].Offer));
        }
        finally
        {
            foreach (var stream in held)
                await stream.DisposeAsync();
        }
    }

    [Fact]
    public async Task Run_OneContactHoldsSilentSockets_AnotherContactStillLinks()
    {
        var answered = await AnsweredByAsync(2);
        List<Stream> silent = [];
        for (var i = 0; i < 8; i++)
            silent.Add(await DialAsync(answered[0].Offer));
        await Task.Delay(200, Token);
        var (peer, offer, certificate) = answered[1];

        await using var link = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);

        await _a.UntilStateAsync(peer, "live");
        foreach (var stream in silent)
            await stream.DisposeAsync();
    }

    [Fact]
    public async Task Run_RemovedContactRingsAgainBeforeTheNextTick_GetsNoOfferAndNoAnswer()
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, peer);
        PhoneStore.RemoveContact(_a.Rig.Db, "raw");
        _a.Befriend(peer, "raw");

        _a.Links.Offer(peer.Npub);
        LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint), ListenerRig.Start);
        await Task.Delay(300, Token);

        Assert.Single(LinkWire.Bodies(_pool, _a.Me, peer));
        _a.Tick();
        await LinkHost.UntilAsync(() => _a.StateOf(peer) is null, "the entry to go");
        await LinkHost.UntilAsync(() => _a.Network.Open == 0, "closed ports");
    }

    private static async Task<int> ReadToEndAsync(Stream stream)
    {
        try
        {
            return await stream.ReadAsync(new byte[1], Token);
        }
        catch (IOException)
        {
            return 0;
        }
    }

    [Fact]
    public async Task Run_SecondLinkToOnePeer_IsRefused()
    {
        var (peer, offer, certificate) = await AnsweredAsync();
        var spare = await DialAsync(offer);
        await using var first = await OpenAsync(await DialAsync(offer), offer, certificate, peer, _a.Me);
        await _a.UntilStateAsync(peer, "live");

        await Assert.ThrowsAnyAsync<Exception>(() => OpenAsync(spare, offer, certificate, peer, _a.Me));
        await LinkHost.UntilAsync(() => _a.Network.Open == 0, "closed ports");
        await Assert.ThrowsAnyAsync<SocketException>(() => DialAsync(offer));
        var again = Body(DirectOp.Offer, NewSid(), certificate.Fingerprint) with { Exp = ListenerRig.Start + 900 };
        LinkWire.Send(_pool, peer, _a.Me, again, ListenerRig.Start + 1);
        await Task.Delay(100, Token);

        Assert.Equal("live", _a.StateOf(peer));
        Assert.DoesNotContain(LinkWire.Bodies(_pool, _a.Me, peer), static b => b.Op == DirectOp.Answer);
    }

    [Fact]
    public async Task Run_CopiedOfferWithAnotherKey_CannotReachLive()
    {
        var (peer, offer, _) = await AnsweredAsync();
        var thief = Certificate();

        await Assert.ThrowsAnyAsync<Exception>(async () =>
        {
            await using var link = await OpenAsync(await DialAsync(offer), offer, thief, peer, _a.Me);
            await link.Completion.WaitAsync(TimeSpan.FromSeconds(10), Token);
            throw new IOException("the listener ended the socket");
        });
        Assert.Equal("connecting", _a.StateOf(peer));
        _a.Rig.Time.Advance(LinkAttempt.ConnectWindow);

        await _a.UntilStateAsync(peer, "unreachable");
        await LinkHost.UntilAsync(() => _a.Network.Open == 0, "closed ports");
        Assert.Empty(_a.Changes);
    }

    [Fact]
    public async Task Run_AnswerFromAnotherOptedInContact_IsIgnored()
    {
        var peer = Person.New();
        var thief = Person.New();
        _a.Befriend(peer, "raw");
        _a.Befriend(thief, "thief");
        _a.OptIn(peer, thief);
        await _a.StartAsync();
        var offer = await LinkWire.OfferAsync(_pool, _a.Me, peer);

        LinkWire.Send(_pool, thief, _a.Me, Body(DirectOp.Answer, offer.Sid, Certificate().Fingerprint), ListenerRig.Start);
        await Task.Delay(100, Token);

        Assert.Equal("offered", _a.StateOf(peer));
        Assert.Equal("offered", _a.StateOf(thief));
    }

    [Fact]
    public async Task Run_NinthPeerOffers_GetsNoAnswer()
    {
        List<Person> peers = [.. Enumerable.Range(0, 9).Select(_ => Low(wantLower: false, _a.Me))];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        await _a.StartAsync();
        _a.OptIn([.. peers]);
        _a.Tick();
        foreach (var peer in peers)
        {
            var offer = await LinkWire.OfferAsync(_pool, _a.Me, peer);
            var sent = Body(DirectOp.Answer, offer.Sid, Certificate().Fingerprint);
            LinkWire.Send(_pool, peer, _a.Me, sent, ListenerRig.Start + 5);
        }

        await _a.UntilStateAsync(peers[8], "closed");

        Assert.All(peers[..8], peer => Assert.Equal("connecting", _a.StateOf(peer)));
        await LinkHost.UntilAsync(
            () => LinkWire.Bodies(_pool, _a.Me, peers[8]).Exists(static b => b.Op == DirectOp.Close),
            "the close"
        );
        var again = Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint);
        LinkWire.Send(_pool, peers[8], _a.Me, again, ListenerRig.Start + 5);
        await Task.Delay(100, Token);
        Assert.Equal("closed", _a.StateOf(peers[8]));

        _a.Rig.Time.Advance(LinkAttempt.ConnectWindow);
        await _a.UntilStateAsync(peers[7], "unreachable");
        _a.Tick();

        await _a.UntilStateAsync(peers[8], "offered");
    }

    private Task UntilOffersSentAsync(List<Person> peers, int count) =>
        LinkHost.UntilAsync(
            () => peers.Count(peer => LinkWire.Bodies(_pool, _a.Me, peer).Any(static b => b.Op == DirectOp.Offer)) == count,
            $"{count} offers on the relay"
        );

    [Fact]
    public async Task Run_ManyOptedInPeers_HoldsSixteenOffersAndOffersToTheRestLater()
    {
        List<Person> peers = [.. Enumerable.Range(0, 18).Select(static _ => Person.New())];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        _a.OptIn([.. peers]);
        await _a.StartAsync();
        int Count(string state) => peers.Count(peer => _a.StateOf(peer) == state);
        try
        {
            await LinkHost.UntilAsync(() => Count("offered") == DirectLinks.MaxOffers, "the first offers");
        }
        catch (TimeoutException e)
        {
            Assert.Fail($"{e.Message}: {string.Join(' ', peers.Select(_a.StateOf))}\n{_a.Rig.LogText()}");
        }
        await UntilOffersSentAsync(peers, DirectLinks.MaxOffers);
        _a.Tick();
        await Task.Delay(100, Token);
        Assert.Equal(DirectLinks.MaxOffers, _a.Network.Open);

        _a.Rig.Time.Advance(LinkAttempt.OfferLife);

        await LinkHost.UntilAsync(
            () => Count("no-answer") == DirectLinks.MaxOffers && Count("offered") == 2,
            "the first offers to end and the last two offers"
        );
    }

    [Fact]
    public async Task Refresh_MoreThanSixteenPeersAndAllBackoffsEnd_OffersToThePeersThatWereNeverOfferedFirst()
    {
        List<Person> peers = [.. Enumerable.Range(0, 18).Select(static _ => Person.New())];
        foreach (var (index, peer) in peers.Index())
            _a.Befriend(peer, $"raw-{index}");
        _a.OptIn([.. peers]);
        await using var links = LinksWithNoTicks(() => [_a.Me.Key()]);
        List<string> In(string state) =>
            [.. links.States().Where(link => link.State == state).Select(static link => link.Peer)];
        links.Refresh();
        await LinkHost.UntilAsync(() => In("offered").Count == DirectLinks.MaxOffers, "the first offers");
        await UntilOffersSentAsync(peers, DirectLinks.MaxOffers);
        var late = peers.Select(static peer => peer.Npub).Except(In("offered")).ToList();

        _a.Rig.Time.Advance(LinkAttempt.OfferLife);
        await LinkHost.UntilAsync(() => In("no-answer").Count == DirectLinks.MaxOffers, "the first offers to end");
        _a.Rig.Time.Advance(DirectLinks.RetryCap);
        links.Refresh();

        await LinkHost.UntilAsync(() => In("offered").Count == DirectLinks.MaxOffers, "the next offers");
        Assert.Equal(2, late.Count);
        Assert.Subset(In("offered").ToHashSet(), late.ToHashSet());
    }

    [Fact]
    public async Task Run_OwnKeyIsReplacedWhileLive_ClosesTheLink()
    {
        PhoneDbHarness.SeedKey(_a.Rig.Db, "extra", ListenerRig.Start);
        var extra = Person.New();
        _a.Rig.Keys.Set("extra", extra.Secret);
        PhoneStore.SetContactKeyId(_a.Rig.Db, _b.Me.Npub, "extra");
        _b.Befriend(extra, "extra");
        _a.OptIn(_b.Me);
        _b.OptIn(extra);
        await _a.StartAsync();
        await _b.StartAsync();
        await _a.UntilStateAsync(_b.Me, "live");

        ReplaceExtraKey();
        _a.Tick();

        await _b.UntilStateAsync(extra, "closed");
        await LinkHost.UntilAsync(() => _a.Changes.Contains(new LinkChange(_b.Me.Npub, LinkPhase.Closed)), "the closed link on this side");
        Assert.False(_a.Links.IsLive(_b.Me.Npub));
    }

    [Theory]
    [InlineData(true, "unreachable")]
    [InlineData(false, "no-answer")]
    public async Task Run_SetupFails_LeavesARecoverableState(bool isAnswer, string expected)
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        _a.Network.IsBroken = true;
        await _a.StartAsync();
        await _a.UntilStateAsync(peer, "no-answer");
        if (isAnswer)
            LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint), ListenerRig.Start);
        await _a.UntilStateAsync(peer, expected);

        _a.Network.IsBroken = false;
        _a.Links.Offer(peer.Npub);

        await _a.UntilStateAsync(peer, "offered");
    }

    [Fact]
    public async Task Run_SetupFailsAndTheNetworkReturns_IsOfferedAgainAtAWatchTickAfterTheBackoff()
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        _a.Network.IsBroken = true;
        await _a.StartAsync();
        await _a.UntilStateAsync(peer, "no-answer");
        _a.Network.IsBroken = false;

        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();

        await _a.UntilStateAsync(peer, "offered");
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Run_NoOwnAddress_SendsNoOfferAndOffersAfterTheBackoffWhenOneReturns(bool isFault)
    {
        _a.OptIn(_b.Me);
        _a.Network.AddressSource = isFault ? static () => throw new NetworkInformationException() : static () => [];
        await _a.StartAsync();
        await _a.UntilStateAsync(_b.Me, "no-answer");
        Assert.Empty(LinkWire.Bodies(_pool, _a.Me, _b.Me));

        _a.Network.AddressSource = null;
        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();

        var offer = await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        Assert.Single(offer.Candidates);
    }

    [Fact]
    public async Task Run_NoOwnAddressWhenThePeerOffers_SendsNoAnswerAndOffersAfterTheBackoff()
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        _a.Network.AddressSource = static () => [];
        await _a.StartAsync();
        await _a.UntilStateAsync(peer, "no-answer");

        LinkWire.Send(_pool, peer, _a.Me, Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint), ListenerRig.Start);

        await _a.UntilStateAsync(peer, "unreachable");
        Assert.Empty(LinkWire.Bodies(_pool, _a.Me, peer));
        _a.Network.AddressSource = null;
        _a.Rig.Time.Advance(DirectLinks.RetryBase * 2);
        _a.Tick();
        await LinkWire.OfferAsync(_pool, _a.Me, peer);
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Run_CloseFromBeforeTheOptInIsReplayed_KeepsTheOfferUntilItGetsNoAnswer(bool isLateOptIn)
    {
        if (!isLateOptIn)
            _a.OptIn(_b.Me);
        await _a.StartAsync();
        if (isLateOptIn)
        {
            _a.Rig.Time.Advance(TimeSpan.FromSeconds(60));
            _a.OptIn(_b.Me);
            _a.Tick();
        }
        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        var close = Body(DirectOp.Close, NewSid(), Certificate().Fingerprint) with { Candidates = [] };

        LinkWire.Send(_pool, _b.Me, _a.Me, close, ListenerRig.Start - (isLateOptIn ? 0 : 60));
        await Task.Delay(300, Token);

        Assert.Equal("offered", _a.StateOf(_b.Me));
        _a.Rig.Time.Advance(LinkAttempt.OfferLife);
        await _a.UntilStateAsync(_b.Me, "no-answer");
        _a.Rig.Time.Advance(DirectLinks.RetryCap);
        _a.Tick();
        await Task.Delay(300, Token);
        Assert.Equal("no-answer", _a.StateOf(_b.Me));
        Assert.Single(LinkWire.Bodies(_pool, _a.Me, _b.Me));
    }

    [Fact]
    public async Task Run_CloseIsReplayedAfterAFailedSetup_StillSendsAnOffer()
    {
        _a.OptIn(_b.Me);
        _a.Network.IsBroken = true;
        await _a.StartAsync();
        await _a.UntilStateAsync(_b.Me, "no-answer");
        var close = Body(DirectOp.Close, NewSid(), Certificate().Fingerprint) with { Candidates = [] };
        LinkWire.Send(_pool, _b.Me, _a.Me, close, ListenerRig.Start - 60);
        await Task.Delay(300, Token);

        _a.Network.IsBroken = false;
        _a.Rig.Time.Advance(DirectLinks.RetryBase);
        _a.Tick();

        await LinkWire.OfferAsync(_pool, _a.Me, _b.Me);
        await _a.UntilStateAsync(_b.Me, "offered");
    }

    [Fact]
    public async Task Run_NpubLeavesTheListAfterOnlyFailedSetups_SendsNoClose()
    {
        _a.OptIn(_b.Me);
        _a.Network.IsBroken = true;
        await _a.StartAsync();
        await _a.UntilStateAsync(_b.Me, "no-answer");

        _a.OptIn();
        _a.Tick();
        await LinkHost.UntilAsync(() => _a.Links.States().Count == 0, "the opt-out");
        await Task.Delay(200, Token);

        Assert.Empty(LinkWire.Bodies(_pool, _a.Me, _b.Me));
    }

    [Fact]
    public async Task Run_FirstDialFailsWithAnIoError_TheNextRoundStillReachesThePeer()
    {
        _a.Network.FaultNextDials(1);
        _b.Network.RefusesDials = true;
        _a.OptIn(_b.Me);
        _b.OptIn(_a.Me);
        await _a.StartAsync();
        await _b.StartAsync();

        for (var i = 0; i < 60 && _a.StateOf(_b.Me) != "live"; i++)
        {
            _a.Rig.Time.Advance(LinkAttempt.DialGap);
            for (var wait = 0; wait < 100 && _a.StateOf(_b.Me) != "live"; wait++)
                await Task.Delay(5, Token);
        }

        await _a.UntilStateAsync(_b.Me, "live");
    }

    [Fact]
    public async Task Run_PeerClosesAfterTheSocketEnded_IsNotOfferedAgain()
    {
        _a.Rig.Db.SetJson("presence", "false");
        _b.Rig.Db.SetJson("presence", "false");
        await LinkedAsync();
        await _b.StopAsync();
        await _a.UntilStateAsync(_b.Me, "reset");
        var offers = LinkWire.Bodies(_pool, _a.Me, _b.Me).Count(static b => b.Op == DirectOp.Offer);
        var sids = LinkWire.Bodies(_pool, _a.Me, _b.Me).Concat(LinkWire.Bodies(_pool, _b.Me, _a.Me)).Select(static b => b.Sid).Distinct();

        foreach (var sid in sids)
            LinkWire.Send(_pool, _b.Me, _a.Me, Body(DirectOp.Close, sid, Certificate().Fingerprint) with { Candidates = [] }, ListenerRig.Start);
        await _a.UntilStateAsync(_b.Me, "closed");
        PhoneStore.BumpAdmissionEpoch(_a.Rig.Db);
        _a.Links.Offer(_b.Me.Npub);
        _a.Rig.Time.Advance(DirectLinks.RetryCap);
        _a.Tick();
        await Task.Delay(300, Token);

        Assert.Equal(offers, LinkWire.Bodies(_pool, _a.Me, _b.Me).Count(static b => b.Op == DirectOp.Offer));
        Assert.Equal("closed", _a.StateOf(_b.Me));
    }

    [Fact]
    public async Task Run_OlderOfferArrivesAfterThePeerClosed_GetsNoAnswerAndNoRetry()
    {
        await LinkedAsync();
        _b.OptIn();
        _b.Tick();
        await _a.UntilStateAsync(_b.Me, "closed");
        var sent = LinkWire.Bodies(_pool, _a.Me, _b.Me).Count;
        var bodies = LinkWire.Bodies(_pool, _b.Me, _a.Me);
        var close = Assert.Single(bodies, static body => body.Op == DirectOp.Close);
        Assert.All(
            bodies.Where(static body => body.Op == DirectOp.Offer),
            offer => Assert.InRange(offer.Exp, 0, close.Exp - DirectOfferGuard.SkewSeconds)
        );

        LinkWire.Send(_pool, _b.Me, _a.Me, Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint), ListenerRig.Start);
        await Task.Delay(300, Token);
        _a.Rig.Time.Advance(DirectLinks.RetryCap);
        _a.Tick();
        await Task.Delay(300, Token);

        Assert.Equal(sent, LinkWire.Bodies(_pool, _a.Me, _b.Me).Count);
        Assert.Equal("closed", _a.StateOf(_b.Me));
    }

    [Fact]
    public async Task Run_ManyOffersFromOneContact_AnswersTenInOneMinute()
    {
        var peer = Low(wantLower: true, _a.Me);
        _a.Befriend(peer, "raw");
        _a.OptIn(peer);
        await _a.StartAsync();
        await LinkWire.OfferAsync(_pool, _a.Me, peer);
        int Answers() =>
            LinkWire.Bodies(_pool, _a.Me, peer).Count(static b => b.Op == DirectOp.Answer);

        for (var i = 0; i < 15; i++)
        {
            var offer = Body(DirectOp.Offer, NewSid(), Certificate().Fingerprint) with
            {
                Exp = ListenerRig.Start + 400 + i,
            };
            LinkWire.Send(_pool, peer, _a.Me, offer, ListenerRig.Start);
            var expected = Math.Min(RateWindow.MinuteCap, i + 1);
            await LinkHost.UntilAsync(() => Answers() >= expected, $"{expected} answers");
        }
        await Task.Delay(100, Token);

        Assert.Equal(RateWindow.MinuteCap, Answers());
        Assert.Equal(1, _a.Network.Open);
    }

    [Fact]
    public async Task Run_WholeLink_LogsNoOfferField()
    {
        await LinkedAsync();
        var bodies = LinkWire
            .Bodies(_pool, _a.Me, _b.Me)
            .Concat(LinkWire.Bodies(_pool, _b.Me, _a.Me))
            .ToList();
        await _a.StopAsync();

        Assert.NotEmpty(bodies);
        Assert.False(
            _a.Rig.Logged(line =>
                line.Contains("10.77.0.1", StringComparison.Ordinal)
                || bodies.Any(body => line.Contains(body.Sid, StringComparison.Ordinal) || line.Contains(body.Fp, StringComparison.Ordinal))
            )
        );
    }

    [Fact]
    public void TryTake_EleventhInOneMinute_IsRefusedUntilTheWindowMoves()
    {
        var window = RateWindow.OfOneMinute();
        for (var i = 0; i < RateWindow.MinuteCap; i++)
            Assert.True(window.TryTake(100));

        Assert.False(window.TryTake(159));
        Assert.True(window.TryTake(160));
    }
}
