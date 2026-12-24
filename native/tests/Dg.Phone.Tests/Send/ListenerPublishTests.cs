using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Tests.Local;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send;

public sealed class ListenerPublishTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    private static (NostrEvent Wrap, string To, string Pub) Wrap()
    {
        var to = TestKeys.New("send-to");
        return (TestKeys.Wrap(to, "secret words", 1_800_000_000), NpubCodec.FromHex(to.Pub), to.Pub);
    }

    private static bool IsLookup(RecordedReq req) => req.Filter.Kinds is [10050];

    [Fact]
    public async Task PublishAsync_CacheMiss_LooksUpTheInboxListOnTheListenerConnectionOnly()
    {
        await using var relay = new FakeRelay();
        var (wrap, to, _) = Wrap();
        await using var rig = LocalRig.With(new RelayPool(TimeProvider.System), [relay.Url]);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, to, [relay.Url], LocalProtocol.FirstOk, 10_000, Ct);

        Assert.True(reply!.Ok);
        Assert.Equal(RouteVia.Relay, reply.Via);
        Assert.Equal(1, relay.Accepted);
        Assert.Single(relay.Reqs, IsLookup);
        Assert.Contains(wrap.Id!, relay.PublishedIds);
    }

    [Fact]
    public async Task PublishAsync_CacheHit_SendsWithNoLookup()
    {
        await using var relay = new FakeRelay();
        var (wrap, to, pub) = Wrap();
        await using var rig = LocalRig.With(new RelayPool(TimeProvider.System), [relay.Url]);
        rig.Db.WriteInboxRelayCache(pub, [], DateTimeOffset.UtcNow.ToUnixTimeSeconds());
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, to, [relay.Url], LocalProtocol.Full, 10_000, Ct);

        Assert.True(reply!.Ok);
        Assert.DoesNotContain(relay.Reqs, IsLookup);
        Assert.Contains(wrap.Id!, relay.PublishedIds);
    }

    [Fact]
    public async Task PublishAsync_RecipientPublishedAnInboxList_SendsThereFirst()
    {
        var recipient = TestKeys.New("send-inbox");
        var pool = new ScriptedPool(TimeProvider.System);
        pool.Events.Add(SendFixtures.InboxList(recipient, DateTimeOffset.UtcNow.ToUnixTimeSeconds() - 5, "wss://inbox.example"));
        var wrap = TestKeys.Wrap(recipient, "hello", 1_800_000_000);
        await using var rig = LocalRig.With(pool, ["wss://own.example"]);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, NpubCodec.FromHex(recipient.Pub), ["wss://card.example"], LocalProtocol.Full, 10_000, Ct);

        Assert.True(reply!.Ok);
        Assert.Equal(
            ["wss://inbox.example", "wss://card.example", "wss://own.example"],
            reply.Results!.Select(r => r.Relay)
        );
    }

    [Fact]
    public async Task PublishAsync_InboxListNamesACleartextLoopbackRelay_DropsIt()
    {
        var recipient = TestKeys.New("send-inbox-loopback");
        var pool = new ScriptedPool(TimeProvider.System);
        pool.Events.Add(SendFixtures.InboxList(recipient, DateTimeOffset.UtcNow.ToUnixTimeSeconds() - 5, "ws://127.0.0.1:9", "wss://inbox.example"));
        var wrap = TestKeys.Wrap(recipient, "hello", 1_800_000_000);
        await using var rig = LocalRig.With(pool, ["wss://own.example"]);
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, NpubCodec.FromHex(recipient.Pub), ["wss://card.example"], LocalProtocol.Full, 10_000, Ct);

        Assert.DoesNotContain("ws://127.0.0.1:9", reply!.Results!.Select(r => r.Relay));
        Assert.Contains("wss://inbox.example", reply.Results!.Select(r => r.Relay));
    }

    [Fact]
    public async Task PublishAsync_InboxListPastTheReplyLimit_IsRefusedAndNothingIsSent()
    {
        var pool = new ScriptedPool(TimeProvider.System);
        var (wrap, to, pub) = Wrap();
        await using var rig = LocalRig.With(pool, ["wss://own.example"]);
        rig.Db.WriteInboxRelayCache(
            pub,
            [.. Enumerable.Range(0, 3).Select(i => $"wss://inbox{i}.example/{new string('a', LocalProtocol.MaxFrameBytes / 3)}")],
            DateTimeOffset.UtcNow.ToUnixTimeSeconds()
        );
        await using var client = await rig.ClientAsync();

        var reply = await client.PublishAsync(wrap, to, ["wss://card.example"], LocalProtocol.FirstOk, 10_000, Ct);

        Assert.Equal("bad-relays", reply?.Error);
        Assert.Empty(pool.Published);
    }

    [Theory]
    [InlineData("wss://card.example/ws?b=2&a=1", "wss://card.example/ws?b=2&a=1")]
    [InlineData("WSS://Card.Example/", "wss://card.example")]
    public async Task HandleAsync_CardRelay_ReachesTheRouterInTheBunCanonicalForm(string given, string expected)
    {
        var (wrap, to, _) = Wrap();
        List<WrapRequest> seen = [];
        var handler = new PublishHandler(new WrapRouter([new Capture(seen)]), () => [], () => 30_000);

        await handler.HandleAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = wrap,
                To = to,
                Relays = [given],
                Mode = LocalProtocol.Full,
            },
            Ct
        );

        Assert.Equal([expected], Assert.Single(seen).CardRelays);
    }

    [Theory]
    [InlineData(null, 30_000L)]
    [InlineData(0L, 30_000L)]
    [InlineData(-5L, 30_000L)]
    [InlineData(1L, 5_000L)]
    [InlineData(20_000L, 20_000L)]
    [InlineData(9_000_000L, 60_000L)]
    public async Task HandleAsync_SenderConfirmWindow_IsPassedOnWithinTheFixedLimits(long? sent, long expected)
    {
        var (wrap, to, _) = Wrap();
        List<WrapRequest> seen = [];
        var handler = new PublishHandler(new WrapRouter([new Capture(seen)]), () => [], () => 30_000);

        await handler.HandleAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = wrap,
                To = to,
                Relays = ["wss://card.example"],
                Mode = LocalProtocol.Full,
                ConfirmMs = sent,
            },
            Ct
        );

        Assert.Equal(expected, Assert.Single(seen).ConfirmMs);
    }

    [Fact]
    public async Task HandleAsync_ValidRequest_SendsThroughTheRouter()
    {
        var (wrap, to, _) = Wrap();
        List<WrapRequest> seen = [];
        var handler = new PublishHandler(
            new WrapRouter([new Capture(seen)]),
            () => ["wss://own.example"],
            () => 30_000
        );

        var reply = await handler.HandleAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = wrap,
                To = to,
                Relays = ["wss://card.example"],
                Mode = LocalProtocol.FirstOk,
            },
            Ct
        );

        Assert.True(reply.Ok);
        Assert.Equal("captured", reply.Via);
        var request = Assert.Single(seen);
        Assert.Equal(to, request.To);
        Assert.Equal(["wss://card.example"], request.CardRelays);
        Assert.True(request.FirstOk);
    }

    private sealed class Capture(List<WrapRequest> seen) : IWrapRoute
    {
        public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken)
        {
            seen.Add(request);
            return ValueTask.FromResult<WrapOutcome?>(new WrapOutcome("captured", new PublishReport([], [], [], [])));
        }
    }
}
