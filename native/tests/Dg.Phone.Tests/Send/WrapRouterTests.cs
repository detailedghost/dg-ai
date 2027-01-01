using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Send;

namespace Dg.Phone.Tests.Send;

public sealed class WrapRouterTests
{
    private static readonly NostrEvent Wrap = new()
    {
        Id = new string('a', 64),
        Pubkey = new string('b', 64),
        CreatedAt = 1,
        Kind = 1059,
        Tags = [],
        Content = "",
    };

    private static readonly WrapRequest Request = new(Wrap, "npub", [], true);

    private sealed class Recorder(string name, List<string> log, string? via) : IWrapRoute
    {
        public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken)
        {
            log.Add(name);
            return ValueTask.FromResult(
                via is null ? null : new WrapOutcome(via, new PublishReport([], [], [], []))
            );
        }
    }

    [Fact]
    public async Task SendAsync_FirstTwoRoutesDecline_UsesTheRelayRouteLast()
    {
        List<string> log = [];
        var router = new WrapRouter(
            [new Recorder("local", log, null), new Recorder("direct", log, null), new Recorder("relay", log, "relay")]
        );

        var outcome = await router.SendAsync(Request, TestContext.Current.CancellationToken);

        Assert.Equal(["local", "direct", "relay"], log);
        Assert.Equal("relay", outcome.Via);
    }

    [Fact]
    public async Task SendAsync_AnEarlierRouteTakesTheWrap_StopsAsking()
    {
        List<string> log = [];
        var router = new WrapRouter(
            [new Recorder("local", log, "local"), new Recorder("direct", log, null), new Recorder("relay", log, "relay")]
        );

        var outcome = await router.SendAsync(Request, TestContext.Current.CancellationToken);

        Assert.Equal(["local"], log);
        Assert.Equal("local", outcome.Via);
    }

    [Fact]
    public async Task SendAsync_NoRouteTakesTheWrap_Throws()
    {
        var router = new WrapRouter([new Recorder("local", [], null)]);

        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await router.SendAsync(Request, TestContext.Current.CancellationToken)
        );
    }

    [Fact]
    public async Task Create_InSliceSix_SendsThroughTheRelayRoute()
    {
        using var harness = new Store.PhoneDbHarness();
        using var db = harness.Open();
        var pool = new Tests.Relay.FakePool();
        var router = WrapRouter.Create(
            new Dg.Phone.Send.Routes.RelayRoute(pool, db, () => ["wss://own.example"], TimeProvider.System)
        );

        var outcome = await router.SendAsync(
            Request with { To = Npub(), CardRelays = ["wss://card.example"] },
            TestContext.Current.CancellationToken
        );

        Assert.Equal(RouteVia.Relay, outcome.Via);
        Assert.Equal(["wss://card.example", "wss://own.example"], pool.Published.SelectMany(relays => relays).Order(StringComparer.Ordinal));
    }

    private static string Npub() => Dg.Phone.Crypto.Nip19.EncodeNpub(Convert.FromHexString(new string('1', 64)));

    [Fact]
    public async Task SendPool_Create_GivesAPoolThatOpensNoConnectionUntilUsed()
    {
        await using var pool = SendPool.Create(TimeProvider.System);

        Assert.Equal(0, pool.Connections);
    }
}
