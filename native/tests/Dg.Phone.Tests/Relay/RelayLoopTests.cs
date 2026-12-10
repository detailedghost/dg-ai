using System.Text;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayLoopTests : IAsyncLifetime
{
    private const long Start = ManualTime.Start;
    private const string Own = "wss://own.example";
    private const string Other = "wss://other.example";

    private static readonly TimeSpan PollStep = TimeSpan.FromMilliseconds(10);

    private readonly ManualTime _time = new();
    private readonly FakePool _pool = new();
    private readonly List<LoopRig> _rigs = [];

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;

    public async ValueTask DisposeAsync()
    {
        foreach (var rig in _rigs)
            await rig.DisposeAsync();
    }

    private LoopRig NewRig(
        string[]? relays = null,
        IReadOnlyList<KeyEntry>? keys = null,
        LivenessOptions? liveness = null
    )
    {
        var rig = new LoopRig(_pool, _time, relays ?? [Own], keys, liveness);
        _rigs.Add(rig);
        return rig;
    }

    private static string[] Contents(IReadOnlyList<OpenedWrap> batch) =>
        [.. batch.Select(item => item.Rumor.Content)];

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_StoredWraps_ReachThePipelineOnceInRumorTimeOrder()
    {
        var rig = NewRig();
        _pool.Events.AddRange([
            TestKeys.Wrap(rig.Me, "late", Start + 3000),
            TestKeys.Wrap(rig.Me, "early", Start + 1000),
            TestKeys.Wrap(rig.Me, "middle", Start + 2000),
        ]);

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);
        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal(["early", "middle", "late"], Contents(rig.Pipeline.Batches[0]));
        Assert.Empty(rig.Pipeline.Batches[1]);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_SameWrapFromTwoRelays_ReachesThePipelineOnce()
    {
        var rig = NewRig();
        var wrap = TestKeys.Wrap(rig.Me, "twice", Start);
        _pool.OnQuery = (_, _, _) => ValueTask.FromResult<IReadOnlyList<NostrEvent>>([wrap, wrap]);

        await rig.Loop.FetchAsync([Own, Other], TestContext.Current.CancellationToken);

        Assert.Equal(["twice"], Contents(rig.Pipeline.Batches[0]));
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_EqualRumorTimes_KeepTheOrderTheRelaysReturned()
    {
        var rig = NewRig();
        var first = TestKeys.Wrap(rig.Me, "first", Start);
        var second = TestKeys.Wrap(rig.Me, "second", Start);
        var third = TestKeys.Wrap(rig.Me, "third", Start);
        _pool.OnQuery = (_, _, _) =>
            ValueTask.FromResult<IReadOnlyList<NostrEvent>>([third, first, second]);

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal(["third", "first", "second"], Contents(rig.Pipeline.Batches[0]));
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_AnyBatch_AsksForGiftWrapsToEveryKeyAndWaitsEightSeconds()
    {
        var first = TestKeys.New("default");
        var work = TestKeys.New("work");
        var rig = NewRig(keys: [first, work]);

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        var filter = _pool.Filters[0];
        Assert.Equal([1059], filter.Kinds);
        Assert.Equal([first.Pub, work.Pub], filter.PTags);
        Assert.Equal(Start - PhoneDb.MessageTtlSeconds, filter.Since);
        Assert.Equal(TimeSpan.FromSeconds(8), _pool.Waits[0]);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_StoredCursor_SetsTheSinceTwoDaysAndAnHourBehindIt()
    {
        var rig = NewRig();
        PhoneStore.WriteCursor(rig.Db, Start - 100);
        var restarted = new RelayLoop(
            new RelayLoopOptions
            {
                Pool = _pool,
                Pipeline = rig.Pipeline,
                Db = rig.Db,
                Time = _time,
                Keys = [rig.Me],
                Relays = [Own],
            }
        );

        await restarted.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal(Start - 100 - 172_800 - 3_600, _pool.Filters[^1].Since);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_Batch_WritesTheCursorAtTheFetchStart()
    {
        var rig = NewRig();
        _time.Advance(TimeSpan.FromSeconds(100));

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal(Start + 100, rig.Cursor);
        Assert.Equal(Start + 100, rig.Loop.Seen.Cursor);
        Assert.Equal([Start + 100], rig.Pipeline.StartedAt);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_ClockMovesDuringTheQuery_WritesTheFetchStartAsTheCursor()
    {
        var rig = NewRig();
        var release = new TaskCompletionSource();
        var queried = new TaskCompletionSource();
        _pool.OnQuery = async (_, _, _) =>
        {
            queried.TrySetResult();
            await release.Task;
            return [];
        };
        var fetching = rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken).AsTask();
        await queried.Task.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );

        _time.Advance(TimeSpan.FromSeconds(90));
        release.SetResult();
        await fetching;

        Assert.Equal(Start, rig.Cursor);
        Assert.Equal(Start, rig.Loop.Seen.Cursor);
        Assert.Equal([Start], rig.Pipeline.StartedAt);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_FirstFetchAfterAnAheadStoredCursor_TakesTheFetchStart()
    {
        var rig = NewRig();
        PhoneStore.WriteCursor(rig.Db, Start + 1000);
        var ahead = new RelayLoop(
            new RelayLoopOptions
            {
                Pool = _pool,
                Pipeline = rig.Pipeline,
                Db = rig.Db,
                Time = _time,
                Keys = [rig.Me],
                Relays = [Own],
            }
        );

        await ahead.FetchAsync([Own], TestContext.Current.CancellationToken);
        var afterFirst = rig.Cursor;
        await ahead.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal(Start, afterFirst);
        Assert.Equal(Start, rig.Cursor);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_NewIdsAndSkippedProbes_AreRememberedAfterThePipelinesIds()
    {
        var rig = NewRig();
        var message = TestKeys.Wrap(rig.Me, "mail", Start);
        var probe = new GiftWrapper(_time).WrapProbe(rig.Me.Secret, rig.Me.Pub);
        _pool.Events.AddRange([probe, message]);

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal([message.Id!, probe.Id!], rig.Loop.Seen.Ids);
        Assert.Equal(["mail"], Contents(rig.Pipeline.Batches[0]));
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_IdsThePipelineDoesNotReturn_AreNotRemembered()
    {
        var rig = NewRig();
        rig.Pipeline.Remember = _ => [];
        _pool.Events.Add(TestKeys.Wrap(rig.Me, "dropped", Start));

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);
        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Empty(rig.Loop.Seen.Ids);
        Assert.Equal(["dropped"], Contents(rig.Pipeline.Batches[1]));
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_WrapForAnotherKeyOrWithGarbageContent_NeverReachesThePipeline()
    {
        var rig = NewRig();
        var stranger = TestKeys.New("stranger");
        _pool.Events.Add(TestKeys.Wrap(stranger, "not mine", Start));
        _pool.OnQuery = (_, _, _) =>
            ValueTask.FromResult<IReadOnlyList<NostrEvent>>([
                .. _pool.Events,
                TestKeys.Wrap(rig.Me, "mangled", Start) with
                {
                    Content = "garbage",
                },
            ]);

        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);

        Assert.Empty(rig.Pipeline.Batches[0]);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_QueryInFlight_HasAlreadyBegunTheSession()
    {
        var rig = NewRig();
        var release = new TaskCompletionSource();
        var queried = new TaskCompletionSource();
        _pool.OnQuery = async (_, _, _) =>
        {
            queried.TrySetResult();
            await release.Task;
            return [];
        };

        var fetching = rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken).AsTask();
        await queried.Task.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(1, rig.Pipeline.Begun);
        Assert.Empty(rig.Pipeline.Batches);
        release.SetResult();
        await fetching;
        Assert.Single(rig.Pipeline.Batches);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_LiveMessageAdvancedTheCursorMeanwhile_KeepsTheLiveCursor()
    {
        var rig = NewRig();
        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);
        rig.Loop.Open();
        var release = new TaskCompletionSource();
        var queried = new TaskCompletionSource();
        _pool.OnQuery = async (_, _, _) =>
        {
            queried.TrySetResult();
            await release.Task;
            return [];
        };

        var fetching = rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken).AsTask();
        await queried.Task.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );
        _time.Advance(TimeSpan.FromSeconds(5));
        _pool.Deliver(TestKeys.Wrap(rig.Me, "live", Start + 5));
        release.SetResult();
        await fetching;

        Assert.Equal(Start + 5, rig.Cursor);
        Assert.Equal(Start + 5, rig.Loop.Seen.Cursor);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_LoopStoppedWhileTheQueryIsInFlight_AppliesNothing()
    {
        var rig = NewRig();
        var release = new TaskCompletionSource();
        var queried = new TaskCompletionSource();
        _pool.OnQuery = async (_, _, _) =>
        {
            queried.TrySetResult();
            await release.Task;
            return [];
        };
        var fetching = rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken).AsTask();
        await queried.Task.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );

        await rig.Loop.DisposeAsync();
        release.SetResult();
        await fetching.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        Assert.Empty(rig.Pipeline.Batches);
        Assert.Equal(0, rig.Cursor);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_QueryFails_LeavesTheCursorAndTheSeenAlone()
    {
        var rig = NewRig();
        _pool.OnQuery = (_, _, _) => throw new InvalidOperationException("relay down");

        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken)
        );

        Assert.Equal(0, rig.Cursor);
        Assert.Empty(rig.Pipeline.Batches);
    }

    [Fact]
    public void Open_AnyCursor_SubscribesToBothWrapKindsForEveryKeyOnTheLoopsRelays()
    {
        var rig = NewRig([Own, Other]);

        rig.Loop.Open();

        Assert.Equal([Own, Other], _pool.Queried[0]);
        var filter = _pool.Filters[0];
        Assert.Equal([1059, 21059], filter.Kinds);
        Assert.Equal([rig.Me.Pub], filter.PTags);
        Assert.Equal(Start - PhoneDb.MessageTtlSeconds, filter.Since);
        Assert.Equal(
            """{"kinds":[1059,21059],"#p":["%PUB%"],"since":%SINCE%}"""
                .Replace("%PUB%", rig.Me.Pub, StringComparison.Ordinal)
                .Replace(
                    "%SINCE%",
                    (Start - PhoneDb.MessageTtlSeconds).ToString(),
                    StringComparison.Ordinal
                ),
            Encoding.UTF8.GetString(filter.ToJson())
        );
    }

    [Fact]
    public void Live_AdmittedEvent_WritesTheCursorToNowAndRemembersTheId()
    {
        var rig = NewRig();
        rig.Loop.Open();
        _time.Advance(TimeSpan.FromSeconds(30));
        var wrap = TestKeys.Wrap(rig.Me, "hello", Start + 30);

        _pool.Deliver(wrap);

        Assert.Equal(Start + 30, rig.Cursor);
        Assert.Equal(Start + 30, rig.Loop.Seen.Cursor);
        Assert.Equal([wrap.Id!], rig.Loop.Seen.Ids);
        Assert.Single(rig.Pipeline.Live);
    }

    [Fact]
    public void Live_KnownVerdict_RemembersNothingAndLeavesTheCursor()
    {
        var rig = NewRig();
        rig.Pipeline.Verdict = _ => LiveVerdict.Known;
        rig.Loop.Open();
        _time.Advance(TimeSpan.FromSeconds(30));

        _pool.Deliver(TestKeys.Wrap(rig.Me, "control", Start + 30));

        Assert.Equal(0, rig.Cursor);
        Assert.Empty(rig.Loop.Seen.Ids);
    }

    [Theory]
    [InlineData(LiveVerdict.Known)]
    [InlineData(LiveVerdict.Stranger)]
    [InlineData(LiveVerdict.Admitted)]
    public void Live_SameIdTwice_AsksThePipelineOnce(LiveVerdict verdict)
    {
        var rig = NewRig();
        rig.Pipeline.Verdict = _ => verdict;
        rig.Loop.Open();
        var wrap = TestKeys.Wrap(rig.Me, "again", Start);

        _pool.Deliver(wrap);
        _pool.Deliver(wrap);

        Assert.Single(rig.Pipeline.Live);
    }

    [Fact(Timeout = 30_000)]
    public async Task Live_IdAlreadyRememberedByACatchUp_IsNotAskedAgain()
    {
        var rig = NewRig();
        var wrap = TestKeys.Wrap(rig.Me, "seen", Start);
        _pool.Events.Add(wrap);
        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);
        rig.Loop.Open();

        _pool.Deliver(wrap);

        Assert.Empty(rig.Pipeline.Live);
    }

    [Fact(Timeout = 30_000)]
    public async Task Live_DeliveriesFromManyRelayThreads_ReachThePipelineOneAtATime()
    {
        var rig = NewRig();
        rig.Pipeline.Work = () => Thread.Sleep(1);
        rig.Loop.Open();
        var wraps = Enumerable
            .Range(0, 40)
            .Select(index => TestKeys.Wrap(rig.Me, $"m{index}", Start + index))
            .ToArray();

        await Parallel.ForEachAsync(
            wraps,
            new ParallelOptions
            {
                MaxDegreeOfParallelism = 8,
                CancellationToken = TestContext.Current.CancellationToken,
            },
            (wrap, _) =>
            {
                _pool.Deliver(wrap);
                return ValueTask.CompletedTask;
            }
        );

        Assert.Equal(40, rig.Pipeline.Live.Count);
        Assert.Equal(1, rig.Pipeline.MaxConcurrent);
    }

    [Fact(Timeout = 30_000)]
    public async Task CatchUpAsync_AfterTheFetch_ReopensTheSubscriptionFromTheNewCursor()
    {
        var rig = NewRig();
        rig.Loop.Open();
        _time.Advance(TimeSpan.FromSeconds(100));

        await rig.Loop.CatchUpAsync([Own], TestContext.Current.CancellationToken);

        Assert.Equal(1, _pool.SubscriptionCloses);
        Assert.Equal(1, _pool.LiveListeners);
        var reopened = _pool.Filters[^1];
        Assert.Equal([1059, 21059], reopened.Kinds);
        Assert.Equal(
            Start + 100 - PhoneDb.LookbackSeconds - RelaySince.MarginSeconds,
            reopened.Since
        );
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_EchoedProbe_LogsOneHeartbeatAndStoresNothing()
    {
        var rig = NewRig();
        rig.Loop.Open();

        var outcome = await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);

        Assert.Equal(ProbeOutcome.Heartbeat, outcome);
        Assert.Equal(["phone: listener heartbeat"], rig.Logs);
        Assert.Single(rig.Pipeline.Live);
        Assert.Equal(0, rig.Cursor);
        Assert.DoesNotContain(rig.Logs, line =>
            line.Contains("dg-probe", StringComparison.Ordinal)
        );
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_RelayNeverAcknowledges_DoesNotAskForTheProbeById()
    {
        var rig = NewRig();
        _pool.Ack = (_, _) => ValueTask.FromResult(new PublishAck(false, "publish timed out"));
        rig.Loop.Open();
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Resubscribed, await probing);
        Assert.DoesNotContain(_pool.Filters, filter => filter.Ids is not null);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_AcceptedButNeverEchoed_ResubscribesAndCatchesUp()
    {
        var rig = NewRig();
        _pool.Deaf = true;
        var sitting = TestKeys.Wrap(rig.Me, "sitting on the relay", Start);
        _pool.Events.Add(sitting);
        rig.Loop.Open();
        _time.Advance(TimeSpan.FromSeconds(500));
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Resubscribed, await probing);
        Assert.Equal(["phone: listener resubscribe"], rig.Logs);
        Assert.Equal(
            [
                [Own],
            ],
            _pool.Closed
        );
        Assert.Equal(["sitting on the relay"], Contents(rig.Pipeline.Batches.Single()));
        Assert.Equal(Start + 500 + 3, rig.Cursor);
        Assert.Equal(1, _pool.LiveListeners);
        Assert.DoesNotContain(rig.Logs, line =>
            line.Contains("sitting", StringComparison.Ordinal)
            || line.Contains("dg-probe", StringComparison.Ordinal)
        );
        Assert.DoesNotContain(_pool.Filters, filter => filter.Ids is not null);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_ResubscribeReplaysStoredWrapBeforeTheFetch_StillCatchesItUp()
    {
        var rig = NewRig();
        _pool.Deaf = true;
        var sitting = TestKeys.Wrap(rig.Me, "sitting on the relay", Start);
        rig.Loop.Open();
        _pool.Events.Add(sitting);
        _pool.ReplayOnSubscribe = true;
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Resubscribed, await probing);
        List<string> handled =
        [
            .. rig.Pipeline.Live.Select(wrap => TestKeys.TextOf(wrap, rig.Me)),
            .. Contents(rig.Pipeline.Batches.Single()),
        ];
        Assert.Equal(["sitting on the relay"], handled.Where(text => text != "dg-probe"));
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_QueryBlocksUntilALiveEventIsAdmitted_DoesNotDeadlock()
    {
        var rig = NewRig();
        _pool.Deaf = true;
        var late = TestKeys.Wrap(rig.Me, "arrives during the fetch", Start + 1);
        var admitted = false;
        _pool.OnQuery = (_, _, _) =>
        {
            admitted = Task.Run(() => _pool.Deliver(late)).Wait(TimeSpan.FromSeconds(5));
            return ValueTask.FromResult<IReadOnlyList<NostrEvent>>([]);
        };
        rig.Loop.Open();
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Resubscribed, await probing);
        Assert.True(admitted);
        Assert.Contains(late.Id!, rig.Loop.Seen.Ids);
        Assert.Single(rig.Pipeline.Live, wrap => wrap.Id == late.Id);
        Assert.Empty(rig.Pipeline.Batches.Single());
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_BeginCatchUpThrows_LaterLiveAdmissionStillPersistsTheCursor()
    {
        var rig = NewRig();
        rig.Loop.Open();
        rig.Pipeline.BeginFault = () => new InvalidOperationException("phone.db unreadable");
        await Assert.ThrowsAsync<InvalidOperationException>(async () =>
            await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken)
        );
        rig.Pipeline.BeginFault = null;

        _pool.Deliver(TestKeys.Wrap(rig.Me, "after the failure", Start));

        Assert.Equal(Start, rig.Cursor);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_SubscribeThrowsAfterTheFetchBegan_LaterLiveAdmissionStillPersistsTheCursor()
    {
        var rig = NewRig();
        _pool.Deaf = true;
        rig.Loop.Open();
        var calls = 0;
        _pool.SubscribeFault = () =>
            ++calls == 1 ? new InvalidOperationException("subscribe failed") : null;
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);
        Assert.Equal(ProbeOutcome.Failed, await probing);
        _pool.Handlers[0](TestKeys.Wrap(rig.Me, "after the failure", Start + 1));

        Assert.True(rig.Cursor >= Start);
        Assert.Equal(rig.Loop.Seen.Cursor, rig.Cursor);
    }

    [Fact(Timeout = 30_000)]
    public async Task FetchAsync_QueryFails_LiveAdmissionDoesNotMoveTheCursorPastTheUnfetchedGap()
    {
        var rig = NewRig();
        rig.Loop.Open();
        var before = rig.Loop.Seen.Cursor;
        _pool.OnQuery = (_, _, _) => throw new IOException("relay down");
        await Assert.ThrowsAsync<IOException>(async () =>
            await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken)
        );
        var live = TestKeys.Wrap(rig.Me, "while the fetch was failing", Start);

        _pool.Deliver(live);

        Assert.Contains(live.Id!, rig.Loop.Seen.Ids);
        Assert.Equal(before, rig.Loop.Seen.Cursor);
        Assert.Equal(before, rig.Cursor);
        _pool.OnQuery = null;
        await rig.Loop.FetchAsync([Own], TestContext.Current.CancellationToken);
        Assert.Equal(Start, rig.Loop.Seen.Cursor);
        Assert.Equal(Start, rig.Cursor);
    }

    [Fact(Timeout = 30_000)]
    public async Task CatchUpAsync_LateEventFromTheClosedSubscription_IsAdmittedAndKeepsTheFetchedIds()
    {
        var rig = NewRig();
        var fetched = TestKeys.Wrap(rig.Me, "fetched", Start);
        var late = TestKeys.Wrap(rig.Me, "late", Start + 1);
        rig.Loop.Open();
        _pool.Events.Add(fetched);

        await rig.Loop.CatchUpAsync([Own], TestContext.Current.CancellationToken);
        _pool.Handlers[0](late);

        Assert.Equal([fetched.Id!, late.Id!], rig.Loop.Seen.Ids);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_EveryRelayRejects_LogsProbeFailedAndKeepsTheSubscription()
    {
        var rig = NewRig();
        _pool.Ack = (_, _) => ValueTask.FromResult(new PublishAck(false, "blocked"));
        rig.Loop.Open();
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Failed, await probing);
        Assert.Equal(["phone: listener probe-failed"], rig.Logs);
        Assert.Empty(_pool.Closed);
        Assert.Equal(0, _pool.SubscriptionCloses);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_PublishThrows_LogsProbeFailed()
    {
        var rig = NewRig();
        _pool.PublishFault = () => new InvalidOperationException("boom");
        rig.Loop.Open();

        var outcome = await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);

        Assert.Equal(ProbeOutcome.Failed, outcome);
        Assert.Equal(["phone: listener probe-failed"], rig.Logs);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_NoRelay_LogsProbeFailedAndPublishesNothing()
    {
        var rig = NewRig(relays: []);

        var outcome = await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);

        Assert.Equal(ProbeOutcome.Failed, outcome);
        Assert.Equal(["phone: listener probe-failed"], rig.Logs);
        Assert.Empty(_pool.Published);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_TwoChecks_ProbeOneRelayEachAndRotate()
    {
        var rig = NewRig([Own, Other]);
        rig.Loop.Open();

        await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);
        await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);
        await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);

        Assert.Equal(
            [
                [Own],
                [Other],
                [Own],
            ],
            _pool.Published
        );
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_AnotherKeyLoadedFirst_StillSignsWithTheNumberKey()
    {
        var first = TestKeys.New("aaa");
        var number = TestKeys.New(PhoneStore.DefaultNumberKeyId);
        var rig = NewRig(keys: [first, number]);
        rig.Loop.Open();

        await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);

        var rumor = Nip59.Unwrap(_pool.Events.Single(), [number]).Rumor!;
        Assert.Equal(number.Pub, rumor.Pubkey);
        Assert.Contains(rumor.Tags, tag => tag.SequenceEqual(["p", number.Pub]));
        Assert.Contains(rumor.Tags, tag => tag.SequenceEqual(["t", "dg-probe"]));
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_AnotherSectionIsRunning_SkipsWithoutPublishing()
    {
        var rig = NewRig();
        var started = new TaskCompletionSource();
        var release = new TaskCompletionSource();
        var holding = rig
            .Loop.RunExclusiveAsync(
                async _ =>
                {
                    started.SetResult();
                    await release.Task;
                },
                TestContext.Current.CancellationToken
            )
            .AsTask();
        await started.Task;

        var outcome = await rig.Loop.ProbeAsync(TestContext.Current.CancellationToken);

        Assert.Equal(ProbeOutcome.Skipped, outcome);
        Assert.Empty(_pool.Published);
        Assert.Empty(rig.Logs);
        release.SetResult();
        Assert.True(await holding);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_LoopStoppedWhilePublishing_LogsNothingMore()
    {
        var rig = NewRig();
        var release = new TaskCompletionSource();
        var publishing = new TaskCompletionSource();
        _pool.Ack = async (_, _) =>
        {
            publishing.TrySetResult();
            await release.Task;
            throw new InvalidOperationException("late failure");
        };
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();
        await publishing.Task.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );

        await rig.Loop.DisposeAsync();
        release.SetResult();
        var outcome = await probing.WaitAsync(
            TimeSpan.FromSeconds(5),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(ProbeOutcome.Skipped, outcome);
        Assert.Empty(rig.Logs);
    }

    [Fact(Timeout = 30_000)]
    public async Task ProbeAsync_CatchUpThrowsAfterTheResubscribe_LogsProbeFailedToo()
    {
        var rig = NewRig();
        _pool.Deaf = true;
        rig.Loop.Open();
        _pool.OnQuery = (_, _, _) => throw new InvalidOperationException("relay down");
        var probing = rig.Loop.ProbeAsync(TestContext.Current.CancellationToken).AsTask();

        await _time.PollAsync(probing, PollStep);

        Assert.Equal(ProbeOutcome.Failed, await probing);
        Assert.Equal(["phone: listener resubscribe", "phone: listener probe-failed"], rig.Logs);
    }

    [Fact(Timeout = 30_000)]
    public async Task LivenessAsync_DrawsTheJitteredGapsAndProbesAfterEach()
    {
        List<double> draws = [0, 0.5];
        var next = 0;
        var rig = NewRig(
            liveness: new LivenessOptions
            {
                Random = () => draws[Math.Min(next++, draws.Count - 1)],
            }
        );
        rig.Loop.Open();
        using var cancel = new CancellationTokenSource();
        List<ProbeOutcome> outcomes = [];
        var consuming = Task.Run(
            async () =>
            {
                await foreach (var outcome in rig.Loop.LivenessAsync(cancel.Token))
                    outcomes.Add(outcome);
            },
            TestContext.Current.CancellationToken
        );

        await _time.WaitForTimerAsync(TimeSpan.FromMilliseconds(120_000));
        _time.Advance(TimeSpan.FromMilliseconds(120_000));
        await _time.WaitForTimerAsync(TimeSpan.FromMilliseconds(210_000));

        Assert.Equal([ProbeOutcome.Heartbeat], outcomes);
        await cancel.CancelAsync();
        await consuming.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);
        Assert.Equal(["phone: listener heartbeat"], rig.Logs);
        Assert.Empty(_time.Pending());
    }

    [Fact(Timeout = 30_000)]
    public async Task LivenessAsync_LoopDisposed_EndsAndArmsNothingElse()
    {
        var rig = NewRig();
        var consuming = Task.Run(
            async () =>
            {
                await foreach (
                    var _ in rig.Loop.LivenessAsync(TestContext.Current.CancellationToken)
                ) { }
            },
            TestContext.Current.CancellationToken
        );
        await _time.WaitForTimerAsync(TimeSpan.FromMilliseconds(120_000));
        await rig.Loop.DisposeAsync();

        await consuming.WaitAsync(TimeSpan.FromSeconds(5), TestContext.Current.CancellationToken);

        Assert.Empty(_time.Pending());
        Assert.Empty(_pool.Published);
    }

    [Fact]
    public async Task DisposeAsync_OpenSubscription_ClosesItAndTheRelayConnections()
    {
        var rig = NewRig([Own, Other]);
        rig.Loop.Open();

        await rig.Loop.DisposeAsync();

        Assert.Equal(1, _pool.SubscriptionCloses);
        Assert.Equal(
            [
                [Own, Other],
            ],
            _pool.Closed
        );
        Assert.Equal(0, _pool.LiveListeners);
    }
}
