using System.Collections.Concurrent;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayPoolTests : IAsyncLifetime
{
    private static readonly TimeSpan Backoff10 = TimeSpan.FromSeconds(10);
    private static readonly TimeSpan PingEvery = TimeSpan.FromSeconds(29);
    private static readonly TimeSpan PingWithin = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan Idle = TimeSpan.FromSeconds(20);
    private static readonly TimeSpan QueryWait = TimeSpan.FromSeconds(8);

    private readonly ManualTime _time = new();
    private readonly FakeRelay _relay = new();
    private readonly KeyEntry _me = TestKeys.New("me");
    private readonly ConcurrentQueue<NostrEvent> _got = new();
    private RelayPool _pool = null!;

    public ValueTask InitializeAsync()
    {
        _pool = new RelayPool(_time, static () => 0.5);
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _pool.DisposeAsync();
        await _relay.DisposeAsync();
    }

    private RelayFilter Live() => InboxFilters.Live([_me.Pub], ManualTime.Start, ManualTime.Start);

    private RelayFilter Inbox() =>
        InboxFilters.CatchUp([_me.Pub], ManualTime.Start, ManualTime.Start);

    private NostrEvent Wrapped(string text = "hi", long? rumorAt = null) =>
        TestKeys.Wrap(_me, text, rumorAt ?? ManualTime.Start);

    private IRelaySubscription Subscribe(params string[] relays) =>
        _pool.Subscribe(relays.Length == 0 ? [_relay.Url] : relays, Live(), _got.Enqueue);

    private async Task SubscribedAsync(FakeRelay? relay = null, int count = 1)
    {
        var target = relay ?? _relay;
        await target.WaitUntilAsync(() => target.Reqs.Count >= count, $"{count} REQ frames");
    }

    private Task GotAsync(int count) =>
        _relay.WaitUntilAsync(() => _got.Count >= count, $"{count} delivered events");

    private ValueTask<IReadOnlyList<NostrEvent>> Query(params string[] relays) =>
        _pool.QueryAsync(
            relays.Length == 0 ? [_relay.Url] : relays,
            Inbox(),
            QueryWait,
            TestContext.Current.CancellationToken
        );

    [Theory]
    [InlineData(0, 3000)]
    [InlineData(2000, 3000)]
    [InlineData(3000, 3000)]
    [InlineData(4000, 3200)]
    [InlineData(8000, 7000)]
    public void DialTimeoutFor_MaxWait_FollowsTheSimplePoolRule(int maxWaitMs, int expectedMs) =>
        Assert.Equal(
            TimeSpan.FromMilliseconds(expectedMs),
            RelayTimings.DialTimeoutFor(TimeSpan.FromMilliseconds(maxWaitMs))
        );

    [Fact]
    public void Timings_Defaults_MatchTheSimplePoolSchedule()
    {
        Assert.Equal(
            [10, 10, 10, 20, 20, 30, 60],
            RelayTimings.Backoff.Select(step => (int)step.TotalSeconds)
        );
        Assert.Equal(PingEvery, RelayTimings.PingEvery);
        Assert.Equal(PingWithin, RelayTimings.PingWithin);
        Assert.Equal(Idle, RelayTimings.Idle);
        Assert.Equal(TimeSpan.FromSeconds(3), RelayTimings.Connect);
    }

    [Fact]
    public async Task QueryAsync_TwoRelaysHoldingTheSameEvent_ReturnsItOnce()
    {
        await using var other = new FakeRelay();
        var shared = Wrapped("shared");
        var onlyOther = Wrapped("only-other", ManualTime.Start + 5);
        _relay.Store(shared);
        other.Store(shared);
        other.Store(onlyOther);

        var found = await Query(_relay.Url, other.Url);

        Assert.Equal(
            [shared.Id, onlyOther.Id],
            found
                .Select(value => value.Id)
                .Order(StringComparer.Ordinal)
                .Select(id => id)
                .OrderBy(id => id == shared.Id ? 0 : 1)
        );
        Assert.Equal(2, found.Count);
    }

    [Fact]
    public async Task QueryAnsweredAsync_OfflineRelay_IsSilentOnlyWhenNoOtherRelayAnswers()
    {
        await using var offline = new FakeRelay { Refuse = true };

        var some = await _pool.QueryAnsweredAsync([_relay.Url, offline.Url], Inbox(), QueryWait, TestContext.Current.CancellationToken);
        var none = await _pool.QueryAnsweredAsync([offline.Url], Inbox(), QueryWait, TestContext.Current.CancellationToken);

        Assert.Equal((false, false), (some.Complete, some.IsSilent));
        Assert.Equal((false, true), (none.Complete, none.IsSilent));
    }

    [Fact]
    public async Task QueryAsync_LimitAndTwoRelays_ReturnsTheNewestOfBoth()
    {
        await using var other = new FakeRelay();
        var times = new long[] { 10, 40, 20, 30 };
        var wraps = times.Select(offset => Wrapped($"at-{offset}", ManualTime.Start + offset)).ToArray();
        _relay.Store(wraps[0]);
        _relay.Store(wraps[1]);
        other.Store(wraps[2]);
        other.Store(wraps[3]);

        var found = await _pool.QueryAsync(
            [_relay.Url, other.Url],
            Inbox() with { Limit = 2 },
            QueryWait,
            TestContext.Current.CancellationToken
        );

        Assert.Equal([wraps[3].Id, wraps[1].Id], found.OrderBy(static value => value.CreatedAt).Select(static value => value.Id));
    }

    [Fact]
    public async Task QueryAsync_MoreEventsInOneSecondThanTheLimit_KeepsTheLowestId()
    {
        NostrEvent[] wraps = [.. Enumerable.Range(0, 6).Select(index => Wrapped($"tie-{index}"))];
        await using var other = new FakeRelay();
        foreach (var wrap in wraps[..3])
            _relay.Store(wrap);
        foreach (var wrap in wraps[3..])
            other.Store(wrap);

        var found = await _pool.QueryAsync(
            [_relay.Url, other.Url],
            Inbox() with { Limit = 3 },
            QueryWait,
            TestContext.Current.CancellationToken
        );

        Assert.Equal(wraps.Select(static value => value.Id).Order(StringComparer.Ordinal).Take(3), found.Select(static value => value.Id).Order(StringComparer.Ordinal));
    }

    [Fact]
    public async Task QueryAsync_Until_LeavesOutEachNewerEventOfARelayThatIgnoresIt()
    {
        _relay.SendUnfiltered = true;
        var older = Wrapped("older", ManualTime.Start + 10);
        _relay.Store(older);
        _relay.Store(Wrapped("newer", ManualTime.Start + 40));

        var found = await _pool.QueryAsync(
            [_relay.Url],
            Inbox() with { Until = older.CreatedAt },
            QueryWait,
            TestContext.Current.CancellationToken
        );

        Assert.Equal([older.Id], found.Select(static value => value.Id));
    }

    [Fact]
    public async Task QueryAsync_EventWithAnAlteredSignature_IsDropped()
    {
        var good = Wrapped("good");
        var bad = Wrapped("bad") with { Sig = new string('0', 128) };
        _relay.Store(bad);
        _relay.Store(good);

        var found = await Query();

        Assert.Equal([good.Id], found.Select(value => value.Id));
    }

    [Fact]
    public async Task QueryAsync_EventWithAnAlteredId_IsDropped()
    {
        var good = Wrapped("good");
        var bad = Wrapped("bad") with { Id = new string('1', 64) };
        _relay.Store(bad);
        _relay.Store(good);

        var found = await Query();

        Assert.Equal([good.Id], found.Select(value => value.Id));
    }

    [Fact]
    public async Task QueryAsync_RelayIgnoresTheFilter_DropsEventsForOtherKeys()
    {
        _relay.SendUnfiltered = true;
        _relay.Store(TestKeys.Wrap(TestKeys.New("stranger"), "not for me", ManualTime.Start));

        Assert.Empty(await Query());
    }

    [Fact(Timeout = 30_000)]
    public async Task QueryAsync_RelayNeverSendsEose_ReturnsWhatItHasAfterTheMaxWait()
    {
        _relay.StallEose = true;
        var stored = Wrapped("stuck");
        _relay.Store(stored);
        var query = Query().AsTask();
        await SubscribedAsync();
        await Task.Delay(150, TestContext.Current.CancellationToken);
        await _time.WaitForTimerAsync(QueryWait);

        _time.Advance(QueryWait);

        var found = await query.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );
        Assert.Equal([stored.Id], found.Select(value => value.Id));
    }

    [Fact]
    public async Task QueryAsync_UnreachableRelay_ReturnsTheOthersWithoutWaiting()
    {
        var dead = new FakeRelay();
        var deadUrl = dead.Url;
        await dead.DisposeAsync();
        var stored = Wrapped();
        _relay.Store(stored);

        var found = await Query(deadUrl, _relay.Url);

        Assert.Equal([stored.Id], found.Select(value => value.Id));
    }

    [Fact]
    public async Task QueryAsync_SecondQueryOnTheSameRelay_ReusesTheConnection()
    {
        await Query();
        await Query();

        Assert.Equal(1, _relay.Accepted);
        Assert.Equal(2, _relay.Reqs.Count);
    }

    [Fact]
    public async Task QueryAsync_Canceled_ThrowsAndLeavesNoSubscriptionOpen()
    {
        _relay.StallEose = true;
        using var cancel = new CancellationTokenSource();
        var query = _pool.QueryAsync([_relay.Url], Inbox(), QueryWait, cancel.Token).AsTask();
        await SubscribedAsync();

        await cancel.CancelAsync();

        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => query);
        await _relay.WaitUntilAsync(() => _relay.Closes.Count == 1, "the CLOSE frame");
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_RelayAccepts_ReturnsAcceptedAndTheRelayHoldsTheEvent()
    {
        var value = Wrapped();

        var acks = await _pool.PublishAsync(
            [_relay.Url],
            value,
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );

        Assert.Equal([new PublishAck(true)], acks);
        Assert.Equal([value.Id!], _relay.PublishedIds);
        Assert.Contains(_relay.Stored, stored => stored.Id == value.Id);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_RelayRejects_ReturnsItsReason()
    {
        _relay.Ok = OkMode.Reject;
        _relay.RejectReason = "blocked: no";

        var acks = await _pool.PublishAsync(
            [_relay.Url],
            Wrapped(),
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );

        Assert.Equal([new PublishAck(false, "blocked: no")], acks);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_RelayStaysSilent_ReportsATimeoutAfterTheConfirmWindow()
    {
        _relay.Ok = OkMode.Silent;
        var confirm = TimeSpan.FromSeconds(5);
        var publishing = _pool
            .PublishAsync([_relay.Url], Wrapped(), confirm, TestContext.Current.CancellationToken)
            .AsTask();
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Count == 1, "the EVENT frame");
        await _time.WaitForTimerAsync(confirm);

        _time.Advance(confirm);

        var acks = await publishing.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );
        Assert.Equal([new PublishAck(false, "publish timed out")], acks);
        Assert.Equal(1, _relay.Open);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_SocketDropsBeforeTheOk_ReportsTheRelayAsUnconfirmed()
    {
        _relay.Ok = OkMode.Drop;
        var confirm = TimeSpan.FromSeconds(5);
        var publishing = RelayPublisher
            .PublishAsync(
                _pool,
                [_relay.Url],
                Wrapped(),
                new PublishOptions { ConfirmMs = 5000, ConfirmById = false },
                _time,
                TestContext.Current.CancellationToken
            )
            .AsTask();
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Count == 1, "the EVENT frame");
        await _time.WaitForTimerAsync(Backoff10);

        _time.Advance(confirm);

        var report = await publishing.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );
        Assert.Equal(
            [new RelayResult(_relay.Url, RelayStatus.Unconfirmed, "timeout")],
            report.Results
        );
        Assert.Empty(report.Failed);
        Assert.True(report.ShouldSaveOutgoing);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_SlowDial_StartsTheConfirmWindowOnceTheSocketIsOpen()
    {
        _relay.Ok = OkMode.Silent;
        _relay.HoldHandshake = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        var confirm = TimeSpan.FromSeconds(3);
        var value = Wrapped();
        var publishing = _pool
            .PublishAsync([_relay.Url], value, confirm, TestContext.Current.CancellationToken)
            .AsTask();
        await _time.WaitForTimerAsync(RelayTimings.Connect);
        _time.Advance(TimeSpan.FromSeconds(2));

        _relay.HoldHandshake.SetResult();
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Count == 1, "the EVENT frame");
        await _time.WaitForTimerAsync(confirm);
        _time.Advance(TimeSpan.FromSeconds(1));
        await _relay.InjectAsync($"[\"OK\",\"{value.Id}\",true,\"\"]");

        var acks = await publishing.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );
        Assert.Equal([new PublishAck(true)], acks);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_RelayRejectsWithAnUnpairedSurrogateReason_ReportsTheRejection()
    {
        _relay.Ok = OkMode.Silent;
        var value = Wrapped();
        var publishing = _pool
            .PublishAsync(
                [_relay.Url],
                value,
                TimeSpan.FromSeconds(10),
                TestContext.Current.CancellationToken
            )
            .AsTask();
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Count == 1, "the EVENT frame");

        await _relay.InjectAsync($"[\"OK\",\"{value.Id}\",false,\"\\ud800\"]");

        var acks = await publishing.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );
        Assert.Equal([new PublishAck(false, "\uFFFD")], acks);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_UnreachableRelay_ReportsAConnectionFailure()
    {
        var dead = new FakeRelay();
        var deadUrl = dead.Url;
        await dead.DisposeAsync();

        var acks = await _pool.PublishAsync(
            [deadUrl],
            Wrapped(),
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );

        Assert.Equal([new PublishAck(false, "connection failure: connection failed")], acks);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_SameRelayTwice_RejectsTheDuplicate()
    {
        var acks = await _pool.PublishAsync(
            [_relay.Url, _relay.Url],
            Wrapped(),
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );

        Assert.Equal([new PublishAck(true), new PublishAck(false, "duplicate url")], acks);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_UnusableRelayUrl_RejectsItByName()
    {
        var acks = await _pool.PublishAsync(
            ["ftp://relay.example", _relay.Url],
            Wrapped(),
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(
            [new PublishAck(false, "Invalid URL: ftp://relay.example"), new PublishAck(true)],
            acks
        );
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_CleartextRemoteRelayUrl_RejectsItByName()
    {
        var acks = await _pool.PublishAsync(
            ["ws://relay.example", _relay.Url],
            Wrapped(),
            TimeSpan.FromSeconds(10),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(
            [new PublishAck(false, "Invalid URL: ws://relay.example"), new PublishAck(true)],
            acks
        );
    }

    [Fact]
    public async Task Subscribe_StoredEventAtOpen_IsDelivered()
    {
        var stored = Wrapped();
        _relay.Store(stored);

        using var _ = new Closer(Subscribe());
        await GotAsync(1);

        Assert.Equal(stored.Id, _got.Single().Id);
    }

    [Fact(Timeout = 30_000)]
    public async Task Subscribe_SameEventFromTwoRelays_IsDeliveredOnce()
    {
        await using var other = new FakeRelay();
        using var _ = new Closer(Subscribe(_relay.Url, other.Url));
        await SubscribedAsync();
        await SubscribedAsync(other);
        var value = Wrapped();

        _relay.Push(value);
        other.Push(value);
        var marker = Wrapped("marker", ManualTime.Start + 9);
        _relay.Push(marker);
        await GotAsync(2);
        other.Push(marker);
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Equal([value.Id, marker.Id], _got.Select(item => item.Id));
    }

    [Fact]
    public async Task Subscribe_EventForAnotherKeyOrWithABadSignature_IsNotDelivered()
    {
        _relay.SendUnfiltered = true;
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();
        var good = Wrapped("good");

        _relay.Push(TestKeys.Wrap(TestKeys.New("stranger"), "elsewhere", ManualTime.Start));
        _relay.Push(Wrapped("forged") with { Sig = new string('0', 128) });
        _relay.Push(good);
        await GotAsync(1);

        Assert.Equal([good.Id], _got.Select(item => item.Id));
    }

    [Fact]
    public async Task Subscribe_HandlerThrows_KeepsDeliveringLaterEvents()
    {
        var calls = 0;
        List<string> ids = [];
        using var _ = new Closer(_pool.Subscribe([_relay.Url], Live(), value =>
            {
                ids.Add(value.Id!);
                if (Interlocked.Increment(ref calls) == 1)
                    throw new InvalidOperationException("boom");
            }));
        await SubscribedAsync();
        var first = Wrapped("first");
        var second = Wrapped("second", ManualTime.Start + 1);

        _relay.Push(first);
        _relay.Push(second);
        await _relay.WaitUntilAsync(() => Volatile.Read(ref calls) == 2, "the second delivery");

        Assert.Equal([first.Id!, second.Id!], ids);
        Assert.Equal(1, _relay.Accepted);
    }

    [Fact(Timeout = 30_000)]
    public async Task Subscribe_RelaySendsUnpairedSurrogateFrames_KeepsTheSocketAndDisposesCleanly()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();

        await _relay.InjectAsync("""["EOSE","\ud800"]""");
        await _relay.InjectAsync("""["OK","\udc00",true,"x"]""");
        await _relay.InjectAsync("""["EVENT","\ud800",{"id":"a"}]""");
        await _relay.InjectAsync("""["CLOSED","\ud800","x"]""");
        var good = Wrapped();
        _relay.Push(good);
        await GotAsync(1);

        Assert.Equal([good.Id], _got.Select(item => item.Id));
        Assert.Equal(1, _relay.Accepted);
        await _pool
            .DisposeAsync()
            .AsTask()
            .WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the socket to close");
    }

    [Fact(Timeout = 30_000)]
    public async Task Subscribe_Close_SendsCloseAndStopsDelivery()
    {
        var subscription = Subscribe();
        await SubscribedAsync();

        subscription.Close();
        await _relay.WaitUntilAsync(() => _relay.Closes.Count == 1, "the CLOSE frame");
        _relay.Push(Wrapped());
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Equal(_relay.Reqs[0].SubId, _relay.Closes[0]);
        Assert.Empty(_got);
    }

    [Fact(Timeout = 30_000)]
    public async Task Subscribe_DroppedSocket_ReconnectsAfterTheBackoffAndKeepsTheNip17Lookback()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();
        var first = Wrapped("first", ManualTime.Start - 100);
        _relay.Push(first);
        await GotAsync(1);

        _relay.DropAll();
        await _time.WaitForTimerAsync(Backoff10);
        await Task.Delay(100, TestContext.Current.CancellationToken);
        Assert.Equal(1, _relay.Accepted);
        _time.Advance(Backoff10);
        await SubscribedAsync(count: 2);

        var second = _relay.Reqs[1];
        var now = _time.GetUtcNow().ToUnixTimeSeconds();
        var expectedSince = Math.Max(
            _relay.Reqs[0].Filter.Since ?? 0,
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
        Assert.Equal(expectedSince, second.Filter.Since);
        Assert.True(second.Filter.Since < first.CreatedAt);
        Assert.Equal(_relay.Reqs[0].Filter.Kinds, second.Filter.Kinds);
        Assert.Equal(_relay.Reqs[0].Filter.PTags, second.Filter.PTags);
        Assert.Equal(2, _relay.Accepted);
        var later = Wrapped("later", ManualTime.Start + 1);
        _relay.Push(later);
        await GotAsync(2);
        Assert.Equal([first.Id, later.Id], _got.Select(item => item.Id));
    }

    [Fact]
    public async Task Subscribe_BackdatedWrapDuringDisconnect_IsDeliveredOnReconnect()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();
        var first = TestKeys.Wrap(_me, "first", ManualTime.Start, wrapAt: ManualTime.Start);
        _relay.Push(first);
        await GotAsync(1);

        _relay.DropAll();
        var missed = TestKeys.Wrap(
            _me,
            "missed-while-down",
            ManualTime.Start,
            wrapAt: first.CreatedAt - 3_600
        );
        _relay.Store(missed);
        await _time.WaitForTimerAsync(Backoff10);
        _time.Advance(Backoff10);
        await SubscribedAsync(count: 2);
        await GotAsync(2);

        Assert.True(missed.CreatedAt < first.CreatedAt);
        Assert.True(_relay.Reqs[1].Filter.Since <= missed.CreatedAt);
        Assert.Equal([first.Id, missed.Id], _got.Select(item => item.Id));
    }

    [Fact]
    public async Task Subscribe_DroppedBeforeAnyEvent_AsksAgainWithTheOriginalSince()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();

        _relay.DropAll();
        await _time.WaitForTimerAsync(Backoff10);
        _time.Advance(Backoff10);
        await SubscribedAsync(count: 2);

        Assert.Equal(_relay.Reqs[0].Filter.Since, _relay.Reqs[1].Filter.Since);
    }

    [Fact]
    public async Task Subscribe_RepeatedFailedReconnects_FollowTheBackoffScheduleAndResetAfterAnOpen()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();
        _relay.Refuse = true;
        _relay.DropAll();

        foreach (var seconds in new[] { 10, 10, 10, 20, 20, 30, 60, 60 })
        {
            var delay = TimeSpan.FromSeconds(seconds);
            await _time.WaitForTimerAsync(delay);
            _time.Advance(delay);
        }
        await _time.WaitForTimerAsync(TimeSpan.FromSeconds(60));
        _relay.Refuse = false;
        _time.Advance(TimeSpan.FromSeconds(60));
        await SubscribedAsync(count: 2);
        _relay.DropAll();

        await _time.WaitForTimerAsync(Backoff10);
        Assert.Equal(2, _relay.Accepted);
    }

    [Fact(Timeout = 30_000)]
    public async Task Subscribe_RelayUnreachableAtTheFirstDial_ClosesWithoutRetrying()
    {
        var dead = new FakeRelay();
        var deadUrl = dead.Url;
        await dead.DisposeAsync();

        using var _ = new Closer(Subscribe(deadUrl));
        await _relay.WaitUntilAsync(() => _pool.Connections == 0, "the connection to be dropped");
        await Task.Delay(100, TestContext.Current.CancellationToken);

        Assert.Empty(_time.Pending());
        Assert.Equal(0, _pool.Connections);
    }

    [Fact]
    public async Task Ping_RelayAnswers_SendsTheDummyReqEveryTwentyNineSecondsAndKeepsTheSocket()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();
        await _time.WaitForTimerAsync(PingEvery);

        _time.Advance(PingEvery);
        await SubscribedAsync(count: 2);

        var ping = _relay.Reqs[1];
        Assert.StartsWith("<forced-ping>", ping.SubId, StringComparison.Ordinal);
        Assert.Equal([new string('a', 64)], ping.Filter.Ids);
        Assert.Equal(1, ping.Filter.Limit);
        await _relay.WaitUntilAsync(() => _relay.Closes.Contains(ping.SubId), "the ping CLOSE");
        await _time.WaitForTimerAsync(PingEvery);
        Assert.Equal(1, _relay.Accepted);
        Assert.Equal(1, _relay.Open);
    }

    [Fact]
    public async Task Ping_NoAnswerWithinTwentySeconds_ClosesTheSocketAndReconnects()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();
        await _time.WaitForTimerAsync(PingEvery);
        _relay.Mute = true;
        _time.Advance(PingEvery);
        await SubscribedAsync(count: 2);
        await _time.WaitForTimerAsync(PingWithin);

        _time.Advance(PingWithin);
        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the socket to close");
        _relay.Mute = false;
        await _time.WaitForTimerAsync(Backoff10);
        _time.Advance(Backoff10);
        await SubscribedAsync(count: 3);

        Assert.Equal(2, _relay.Accepted);
        Assert.Equal(_relay.Reqs[0].Filter.Kinds, _relay.Reqs[2].Filter.Kinds);
    }

    [Fact]
    public async Task Idle_NoSubscriptionOrPublishFor20Seconds_ClosesTheConnection()
    {
        await Query();
        await _time.WaitForTimerAsync(Idle);
        Assert.Equal(1, _relay.Open);

        _time.Advance(Idle);

        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the idle socket to close");
        Assert.Equal(0, _pool.Connections);
    }

    [Fact(Timeout = 30_000)]
    public async Task Idle_DialCanceledBeforeItOpens_ClosesTheOrphanedConnection()
    {
        _relay.HoldHandshake = new TaskCompletionSource(
            TaskCreationOptions.RunContinuationsAsynchronously
        );
        using var cancel = new CancellationTokenSource();
        var query = _pool
            .QueryAsync([_relay.Url], Inbox(), TimeSpan.FromSeconds(2), cancel.Token)
            .AsTask();
        await _time.WaitForTimerAsync(RelayTimings.Connect);
        await cancel.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() =>
            query.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken)
        );

        _relay.HoldHandshake.SetResult();
        await _relay.WaitUntilAsync(() => _relay.Open == 1, "the orphaned dial to open");
        await _time.WaitForTimerAsync(Idle);
        _time.Advance(Idle);

        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the orphaned socket to close");
        Assert.Equal(0, _pool.Connections);
    }

    [Fact]
    public async Task Idle_LiveSubscription_KeepsTheConnectionUntilItIsClosed()
    {
        var subscription = Subscribe();
        await SubscribedAsync();
        Assert.DoesNotContain(Idle, _time.Pending());

        subscription.Close();
        await _time.WaitForTimerAsync(Idle);
        _time.Advance(Idle);

        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the idle socket to close");
    }

    [Fact]
    public async Task Close_Relay_ClosesTheSocketAndStopsAnyReconnect()
    {
        using var _ = new Closer(Subscribe());
        await SubscribedAsync();

        _pool.Close([_relay.Url]);

        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the socket to close");
        Assert.Equal(0, _pool.Connections);
        Assert.Empty(_time.Pending());
    }

    [Fact(Timeout = 30_000)]
    public async Task DisposeAsync_LiveSubscriptionsAndAPendingReconnect_LeaveNothingOpen()
    {
        await using var other = new FakeRelay();
        using var _ = new Closer(Subscribe(_relay.Url, other.Url));
        await SubscribedAsync();
        await SubscribedAsync(other);
        other.Refuse = true;
        other.DropAll();
        await _time.WaitForTimerAsync(Backoff10);

        await _pool
            .DisposeAsync()
            .AsTask()
            .WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        await _relay.WaitUntilAsync(() => _relay.Open == 0, "the first socket to close");
        Assert.Equal(0, other.Open);
        Assert.Equal(0, _pool.Connections);
        Assert.Empty(_time.Pending());
    }

    [Fact(Timeout = 30_000)]
    public async Task FlushAsync_ConfirmWindowEndsBeforeTheWrite_WaitsUntilTheFrameHasLeft()
    {
        var (reads, second) = await BlockedPublishesAsync();

        var flush = _pool.FlushAsync(QueryWait).AsTask();
        await Task.Delay(100, TestContext.Current.CancellationToken);
        var early = flush.IsCompleted;
        reads.SetResult();
        await flush.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

        Assert.False(early);
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Contains(second), "the queued publish");
    }

    [Fact(Timeout = 30_000)]
    public async Task FlushAsync_ConnectionEndsWithFramesInTheQueue_DoesNotWaitForTheLimit()
    {
        var (reads, _) = await BlockedPublishesAsync();
        var flush = _pool.FlushAsync(QueryWait).AsTask();
        await Task.Delay(100, TestContext.Current.CancellationToken);
        var early = flush.IsCompleted;

        _pool.Close([_relay.Url]);
        await flush.WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
        reads.SetResult();

        Assert.False(early);
    }

    [Fact(Timeout = 30_000)]
    public async Task PublishAsync_CanceledWhileTheFrameIsInTheQueue_DropsTheFrameAndSendsTheNextOne()
    {
        var (reads, _) = await BlockedPublishesAsync();
        using var stop = new CancellationTokenSource();
        var canceled = Wrapped("canceled");
        var publish = _pool.PublishAsync([_relay.Url], canceled, QueryWait, stop.Token).AsTask();
        await Task.Delay(100, TestContext.Current.CancellationToken);

        await stop.CancelAsync();
        await Assert.ThrowsAnyAsync<OperationCanceledException>(() => publish);
        var next = Wrapped("next");
        await _pool.PublishAsync([_relay.Url], next, TimeSpan.Zero, TestContext.Current.CancellationToken);
        reads.SetResult();
        await _relay.WaitUntilAsync(() => _relay.PublishedIds.Contains(next.Id), "the next publish");

        Assert.DoesNotContain(canceled.Id, _relay.PublishedIds);
        await _pool.FlushAsync(QueryWait);
    }

    private async Task<(TaskCompletionSource Reads, string Second)> BlockedPublishesAsync()
    {
        var reads = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        _relay.HoldReads = reads;
        var large = Wrapped("first") with { Content = new string('a', 24 * 1024 * 1024) };
        var small = Wrapped("second");
        foreach (var value in new[] { large, small })
        {
            var acks = await _pool.PublishAsync([_relay.Url], value, TimeSpan.Zero, TestContext.Current.CancellationToken);
            Assert.Equal("publish timed out", acks[0].Reason);
        }
        return (reads, small.Id!);
    }

    private sealed class Closer(IRelaySubscription subscription) : IDisposable
    {
        public void Dispose() => subscription.Close();
    }
}
