using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Send;
using Dg.Phone.Store;
using Dg.Phone.Tests.Relay;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Send;

public sealed class Slice6FixTests
{
    private static readonly NostrEvent Event = new()
    {
        Id = new string('e', 64),
        Pubkey = new string('0', 64),
        CreatedAt = 1,
        Kind = 1059,
        Tags = [],
        Content = "",
        Sig = new string('0', 128),
    };

    [Fact]
    public async Task PublishAsync_CallerCancelsAfterTheEarlyReturn_StillSettlesTheSlowRelay()
    {
        var time = new ManualTime();
        var pool = new ScriptedPool(time);
        pool.Plans["wss://a.example"] = new RelayPlan(0, "ok");
        pool.Plans["wss://b.example"] = new RelayPlan(450, "ok");
        using var caller = new CancellationTokenSource();
        using var lifetime = new CancellationTokenSource();
        var publishing = RelayPublisher
            .PublishAsync(
                pool,
                ["wss://a.example", "wss://b.example"],
                Event,
                new PublishOptions { ConfirmMs = 600, FirstOkGraceMs = 200, Lifetime = lifetime.Token },
                time,
                caller.Token
            )
            .AsTask();
        while (!publishing.IsCompleted)
        {
            time.Advance(TimeSpan.FromMilliseconds(5));
            await Task.Delay(2, TestContext.Current.CancellationToken);
            if (pool.Settled.Count > 1)
                break;
        }
        var report = await publishing.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal(["wss://a.example"], report.Ok);

        await caller.CancelAsync();
        for (var i = 0; i < 200 && pool.Settled.Count < 2; i++)
        {
            time.Advance(TimeSpan.FromMilliseconds(50));
            await Task.Delay(2, TestContext.Current.CancellationToken);
        }

        Assert.Contains("wss://b.example", pool.Settled);
    }

    [Fact]
    public async Task PublishAsync_LifetimeEndsAfterTheEarlyReturn_StopsTheSlowRelay()
    {
        var time = new ManualTime();
        var pool = new ScriptedPool(time);
        pool.Plans["wss://a.example"] = new RelayPlan(0, "ok");
        pool.Plans["wss://b.example"] = new RelayPlan(450, "ok");
        using var lifetime = new CancellationTokenSource();
        var publishing = RelayPublisher
            .PublishAsync(
                pool,
                ["wss://a.example", "wss://b.example"],
                Event,
                new PublishOptions { ConfirmMs = 600, FirstOkGraceMs = 200, Lifetime = lifetime.Token },
                time,
                TestContext.Current.CancellationToken
            )
            .AsTask();
        while (!publishing.IsCompleted)
        {
            time.Advance(TimeSpan.FromMilliseconds(5));
            await Task.Delay(2, TestContext.Current.CancellationToken);
        }
        await publishing;
        await lifetime.CancelAsync();
        time.Advance(TimeSpan.FromSeconds(2));
        await Task.Delay(50, TestContext.Current.CancellationToken);

        Assert.DoesNotContain("wss://b.example", pool.Settled);
    }

    [Fact]
    public async Task PublishAsync_CallerCancelsBeforeTheEarlyReturn_Cancels()
    {
        var time = new ManualTime();
        var pool = new ScriptedPool(time);
        pool.Plans["wss://a.example"] = new RelayPlan(450, "ok");
        using var caller = new CancellationTokenSource();
        var publishing = RelayPublisher
            .PublishAsync(
                pool,
                ["wss://a.example"],
                Event,
                new PublishOptions { ConfirmMs = 600, FirstOkGraceMs = 200 },
                time,
                caller.Token
            )
            .AsTask();
        await caller.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publishing);
    }

    [Fact]
    public async Task PublishAsync_PoolReturnsNoAck_ReportsARejectionWithTheDefaultReason()
    {
        var pool = new ScriptedPool(TimeProvider.System) { ReturnNoAcks = true };

        var report = await RelayPublisher.PublishAsync(
            pool,
            ["wss://a.example"],
            Event,
            new PublishOptions { ConfirmMs = 600, ConfirmById = false },
            TimeProvider.System,
            TestContext.Current.CancellationToken
        );

        Assert.Equal([new RelayFailure("wss://a.example", "rejected")], report.Failed);
    }

    [Fact]
    public async Task SendAsync_ASendCancelsForAnotherReason_ReportsThatMemberAsFailed()
    {
        var wrapper = new GiftWrapper(TimeProvider.System);
        var secret = System.Security.Cryptography.SHA256.HashData("room:cancel"u8);
        var rumor = wrapper.Rumor(new RumorDraft(14, "hi", []), secret, 1_800_000_000);
        var peer = Convert.ToHexStringLower(Dg.Phone.Crypto.Schnorr.GetPublicKey(System.Security.Cryptography.SHA256.HashData("room:peer"u8)));
        RoomMember[] members =
        [
            new("+a", Dg.Phone.Crypto.Nip19.EncodeNpub(Convert.FromHexString(peer)), peer, false),
            new("+b", Dg.Phone.Crypto.Nip19.EncodeNpub(Convert.FromHexString(peer)), peer, false),
        ];

        var sent = await RoomFanout.SendAsync(
            wrapper,
            secret,
            rumor,
            members,
            (member, wrap, ct) =>
                member.Handle == "+a"
                    ? throw new OperationCanceledException("lookup limit")
                    : ValueTask.FromResult(new WrapOutcome(RouteVia.Relay, new PublishReport(["x"], [], [], [new RelayResult("x", RelayStatus.Ok)]))),
            TestContext.Current.CancellationToken
        );

        Assert.Single(sent.Members[0].RelaysFailed);
        Assert.Equal(["x"], sent.Members[1].RelaysOk);
    }

    [Fact]
    public async Task HandleAsync_CardEmptyAndOwnRelayNotCanonical_RefusesWithBadRelays()
    {
        var recipient = TestKeys.New("fix-own");
        var wrap = TestKeys.Wrap(recipient, "hi", 1_800_000_000);
        List<WrapRequest> seen = [];
        var handler = new PublishHandler(new WrapRouter([new Capture(seen)]), () => ["ws://10.0.0.1"], () => 30_000);

        var reply = await handler.HandleAsync(
            new LocalRequest
            {
                Op = LocalProtocol.PublishOp,
                Event = wrap,
                To = Dg.Phone.Receive.NpubCodec.FromHex(recipient.Pub),
                Relays = [],
                Mode = LocalProtocol.Full,
            },
            TestContext.Current.CancellationToken
        );

        Assert.False(reply.Ok);
        Assert.Equal("bad-relays", reply.Error);
        Assert.Empty(seen);
    }

    [Fact]
    public async Task WriteInboxRelayCache_TwoConnectionsAtTheSameTime_KeepsEachEntry()
    {
        using var harness = new PhoneDbHarness();
        using var listener = harness.Open();
        using var sender = harness.Open();
        const int Each = 60;

        await Task.WhenAll(Write(listener, "listener"), Write(sender, "sender"));

        foreach (var name in new[] { "listener", "sender" })
        {
            for (var i = 0; i < Each; i++)
                Assert.NotNull(listener.ReadInboxRelayCache($"{name}{i}", PhoneDbHarness.Start, 3600));
        }

        static Task Write(PhoneDb db, string name) =>
            Task.Run(() =>
            {
                for (var i = 0; i < Each; i++)
                    db.WriteInboxRelayCache($"{name}{i}", [], PhoneDbHarness.Start);
            });
    }

    [Theory]
    [InlineData("""{"relays":["wss://c.example"],"at":null}""", false)]
    [InlineData("""{"relays":["wss://c.example"],"at":false}""", false)]
    [InlineData("""{"relays":["wss://c.example"]}""", true)]
    [InlineData("""{"relays":["wss://c.example"],"at":"1799999990"}""", true)]
    [InlineData("""{"relays":["wss://c.example"],"at":"1"}""", false)]
    public void ReadInboxRelayCache_AtOfAnotherShape_ExpiresLikeBun(string entry, bool kept)
    {
        using var harness = new PhoneDbHarness();
        using var db = harness.Open();
        db.SetJson("inbox_relays", $$"""{"pub":{{entry}}}""");

        var found = db.ReadInboxRelayCache("pub", PhoneDbHarness.Start, 3600);

        Assert.Equal(kept, found is not null);
    }

    private sealed class Capture(List<WrapRequest> seen) : IWrapRoute
    {
        public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken)
        {
            seen.Add(request);
            return ValueTask.FromResult<WrapOutcome?>(new WrapOutcome(RouteVia.Relay, new PublishReport([], [], [], [])));
        }
    }
}
