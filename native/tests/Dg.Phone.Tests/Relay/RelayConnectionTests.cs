using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayConnectionTests : IAsyncLifetime
{
    private static readonly TimeSpan Backoff10 = TimeSpan.FromSeconds(10);

    private readonly ManualTime _time = new();
    private readonly FakeRelay _relay = new();
    private readonly KeyEntry _me = TestKeys.New("me");
    private RelayConnection _connection = null!;

    public ValueTask InitializeAsync()
    {
        _connection = new RelayConnection(_relay.Url, _time, static _ => { }, static () => 0.5);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        _connection.Shutdown("test over");
        await _connection.WhenIdleAsync();
        await _relay.DisposeAsync();
    }

    private RelaySub Subscribe() =>
        _connection.Subscribe(
            InboxFilters.Live([_me.Pub], ManualTime.Start, ManualTime.Start),
            new EventSink(static _ => { }, Seen.IdLimit),
            null,
            null,
            dialIfClosed: true
        )!;

    [Fact]
    public async Task Reconnect_EachDroppedGeneration_ReleasesItsLinkedCancellationSource()
    {
        Subscribe();
        await _relay.WaitUntilAsync(() => _relay.Reqs.Count >= 1, "the first REQ");
        Assert.Equal(1, _connection.LiveGenerationSources);

        for (var drop = 1; drop <= 3; drop++)
        {
            _relay.DropAll();
            await _time.WaitForTimerAsync(Backoff10);
            _time.Advance(Backoff10);
            await _relay.WaitUntilAsync(() => _relay.Reqs.Count >= drop + 1, $"REQ number {drop + 1}");
            await _relay.WaitUntilAsync(
                () => _connection.LiveGenerationSources == 1,
                "only the live generation to hold a source"
            );
        }
    }

    [Fact]
    public async Task Reconnect_MoreSubscriptionsThanTheQueueCapacity_ReplaysEachOne()
    {
        const int total = RelayTimings.OutboundCapacity + 20;
        for (var i = 1; i <= total; i++)
        {
            Subscribe();
            if (i % 100 != 0 && i != total)
                continue;
            var sent = i;
            await _relay.WaitUntilAsync(() => _relay.Reqs.Count >= sent, $"{sent} first REQs");
        }

        _relay.DropAll();
        await _time.WaitForTimerAsync(Backoff10);
        _time.Advance(Backoff10);

        await _relay.WaitUntilAsync(() => _relay.Reqs.Count >= 2 * total, "every replayed REQ");
        Assert.Equal(2, _relay.Accepted);
    }

    [Fact]
    public async Task Shutdown_LiveGeneration_ReleasesItsLinkedCancellationSource()
    {
        Subscribe();
        await _relay.WaitUntilAsync(() => _relay.Reqs.Count >= 1, "the first REQ");

        _connection.Shutdown("done");
        await _connection.WhenIdleAsync();

        Assert.Equal(0, _connection.LiveGenerationSources);
    }
}
