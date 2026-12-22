using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayLoopRelayTests : IAsyncLifetime
{
    private const long Start = ManualTime.Start;

    private static readonly TimeSpan Backoff10 = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan PollStep = TimeSpan.FromMilliseconds(10);

    private readonly ManualTime _time = new();
    private readonly FakeRelay _relay = new();
    private RelayPool _pool = null!;
    private LoopRig _rig = null!;

    public ValueTask InitializeAsync()
    {
        _pool = new RelayPool(_time, static () => 0.5);
        _rig = new LoopRig(_pool, _time, [_relay.Url]);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _rig.DisposeAsync();
        await _pool.DisposeAsync();
        await _relay.DisposeAsync();
    }

    private List<RecordedReq> LiveReqs() =>
        [.. _relay.Reqs.Where(req => req.Filter.Kinds is { Count: 2 })];

    private static string[] Contents(IReadOnlyList<OpenedWrap> batch) =>
        [.. batch.Select(item => item.Rumor.Content)];

    [Fact]
    public async Task CatchUp_StoredEvents_AreDeliveredOnceInRumorTimeOrder()
    {
        _relay.Store(TestKeys.Wrap(_rig.Me, "late", Start + 3000));
        _relay.Store(TestKeys.Wrap(_rig.Me, "early", Start + 1000));
        _relay.Store(TestKeys.Wrap(_rig.Me, "middle", Start + 2000));

        await _rig.Loop.FetchAsync([_relay.Url], TestContext.Current.CancellationToken);
        await _rig.Loop.FetchAsync([_relay.Url], TestContext.Current.CancellationToken);

        Assert.Equal(["early", "middle", "late"], Contents(_rig.Pipeline.Batches[0]));
        Assert.Empty(_rig.Pipeline.Batches[1]);
        var asked = _relay.Reqs[0].Filter;
        Assert.Equal([1059], asked.Kinds);
        Assert.Equal([_rig.Me.Pub], asked.PTags);
        Assert.Equal(Start - PhoneDb.MessageTtlSeconds, asked.Since);
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task Reconnect_DroppedSocket_FollowsTheBackoffAndResubscribesWithSince()
    {
        await _rig.Loop.FetchAsync([_relay.Url], TestContext.Current.CancellationToken);
        _rig.Loop.Open();
        await _relay.WaitUntilAsync(() => LiveReqs().Count == 1, "the live REQ");
        var first = TestKeys.Wrap(_rig.Me, "first", Start - 100);
        _relay.Push(first);
        await _relay.WaitUntilAsync(() => _rig.Pipeline.Live.Count == 1, "the first live event");

        _relay.DropAll();
        await _time.WaitForTimerAsync(Backoff10);
        _time.Advance(Backoff10);
        await _relay.WaitUntilAsync(() => LiveReqs().Count == 2, "the second live REQ");

        var now = _time.GetUtcNow().ToUnixTimeSeconds();
        var expectedSince = Math.Max(
            LiveReqs()[0].Filter.Since ?? 0,
            Math.Max(
                0,
                Math.Max(
                    Math.Min(now, first.CreatedAt)
                        - PhoneDb.LookbackSeconds
                        - RelaySince.MarginSeconds,
                    now - PhoneDb.MessageTtlSeconds
                )
            )
        );
        Assert.Equal(expectedSince, LiveReqs()[1].Filter.Since);
        Assert.True(LiveReqs()[1].Filter.Since < first.CreatedAt);
        Assert.Equal([1059, 21059], LiveReqs()[1].Filter.Kinds);
        var second = TestKeys.Wrap(_rig.Me, "second", Start + 1);
        _relay.Push(second);
        await _relay.WaitUntilAsync(() => _rig.Loop.Seen.Cursor == Start + 10, "the live cursor");
        Assert.Equal([first.Id, second.Id], _rig.Pipeline.Live.Select(item => item.Id));
        Assert.Equal(Start + 10, _rig.Cursor);
    }

    [Fact]
    public async Task Probe_AcceptedButNotEchoed_ResubscribesCatchesUpAndLeaksNothing()
    {
        _relay.Deaf = true;
        _rig.Loop.Open();
        await _relay.WaitUntilAsync(() => _relay.Reqs.Count == 1, "the first REQ");
        _relay.Store(TestKeys.Wrap(_rig.Me, "sitting on the relay", Start));
        var probing = _rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Count == 1, "the probe EVENT");

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Resubscribed, await probing);
        Assert.Equal(["phone: listener resubscribe"], _rig.Logs);
        List<string> live = [.. _rig.Pipeline.Live.Select(wrap => TestKeys.TextOf(wrap, _rig.Me))];
        Assert.DoesNotContain(live, text => text is not ("sitting on the relay" or "dg-probe"));
        Assert.Equal(
            ["sitting on the relay"],
            [.. live.Where(text => text != "dg-probe"), .. Contents(_rig.Pipeline.Batches.Single())]
        );
        Assert.Contains(_relay.PublishedIds[0], _rig.Loop.Seen.Ids);
        Assert.True(_relay.Accepted >= 2);
        Assert.DoesNotContain(_rig.Logs, line =>
            line.Contains("sitting", StringComparison.Ordinal)
        );

        await _rig.Loop.DisposeAsync();
        await _pool.DisposeAsync();
        await _relay.WaitUntilAsync(() => _relay.Open == 0, "every socket to close");
        Assert.Equal(0, _pool.Connections);
        Assert.Empty(_time.Pending());
    }

    [Fact]
    public async Task Probe_EchoedByTheRelay_LogsAHeartbeatAndStoresNothing()
    {
        _rig.Loop.Open();
        await _relay.WaitUntilAsync(() => _relay.Reqs.Count == 1, "the first REQ");
        var probing = _rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();
        await _relay.WaitUntilAsync(() => _rig.Pipeline.Live.Count == 1, "the echoed probe");

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Heartbeat, await probing);
        Assert.Equal(["phone: listener heartbeat"], _rig.Logs);
        Assert.Equal(0, _rig.Cursor);
        Assert.Equal(1, _relay.Accepted);
    }

    [Fact]
    public async Task Probe_RelayRejectsIt_LogsProbeFailed()
    {
        _relay.Ok = OkMode.Reject;
        _rig.Loop.Open();
        await _relay.WaitUntilAsync(() => _relay.Reqs.Count == 1, "the first REQ");
        var probing = _rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Failed, await probing);
        Assert.Equal(["phone: listener probe-failed"], _rig.Logs);
    }
}
