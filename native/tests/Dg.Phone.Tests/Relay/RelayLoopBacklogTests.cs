using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayLoopBacklogTests : IAsyncLifetime
{
    private const long Start = ManualTime.Start;
    private const long Cursor = Start - 1000;
    private const string Own = "wss://own.example";

    private readonly ManualTime _time = new();
    private readonly FakePool _pool = new();
    private readonly LoopRig _rig;

    public RelayLoopBacklogTests()
    {
        _rig = new LoopRig(_pool, _time, [Own], cursor: Cursor);
    }

    public ValueTask InitializeAsync() => ValueTask.CompletedTask;

    public ValueTask DisposeAsync() => _rig.DisposeAsync();

    private static CancellationToken Token => TestContext.Current.CancellationToken;

    private void Flood(int count, Func<int, long> at)
    {
        for (var index = 0; index < count; index++)
            _pool.Events.Add(
                new NostrEvent
                {
                    Id = $"{at(index):x8}{index:x56}",
                    Pubkey = new string('a', 64),
                    CreatedAt = at(index),
                    Kind = NostrKinds.GiftWrap,
                    Tags = [["p", new string('b', 64)], ["p", _rig.Me.Pub]],
                    Content = "junk",
                }
            );
    }

    private NostrEvent Mail(string text, long at)
    {
        var wrap = TestKeys.Wrap(_rig.Me, text, at, wrapAt: at);
        _pool.Events.Add(wrap);
        return wrap;
    }

    private string[] Delivered() =>
        [.. _rig.Pipeline.Batches.SelectMany(static batch => batch).Select(static item => item.Rumor.Content)];

    private async Task DrainAsync(int most = 20)
    {
        for (var page = 0; page < most && _rig.Loop.HasBacklog; page++)
            await _rig.Loop.FetchBacklogAsync(Token);
        Assert.False(_rig.Loop.HasBacklog);
    }

    [Fact]
    public async Task FetchAsync_FewerWrapsThanTheLimit_ReadsOnePageAndMovesTheCursor()
    {
        Mail("only", Start - 500);

        await _rig.Loop.FetchAsync([Own], Token);

        Assert.False(_rig.Loop.HasBacklog);
        Assert.Equal(5_000, Assert.Single(_pool.Filters).Limit);
        Assert.Null(_pool.Filters[0].Until);
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task FetchAsync_OldestMessageIsPastTheLimit_HoldsTheCursorUntilTheNextPageHasIt()
    {
        Mail("oldest", Start - 900);
        Flood(5_000, static index => Start - 500 + (index / 50));

        await _rig.Loop.FetchAsync([Own], Token);

        Assert.Empty(Delivered());
        Assert.True(_rig.Loop.HasBacklog);
        Assert.Equal(Cursor, _rig.Cursor);
        _time.Advance(TimeSpan.FromSeconds(30));

        await _rig.Loop.FetchBacklogAsync(Token);

        Assert.Equal(["oldest"], Delivered());
        Assert.Equal(Start - 500, _pool.Filters[1].Until);
        Assert.False(_rig.Loop.HasBacklog);
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task Live_MessageWhileABacklogIsOpen_LeavesTheCursor()
    {
        Flood(5_000, static index => Start - 500 + (index / 50));
        await _rig.Loop.FetchAsync([Own], Token);
        _rig.Loop.Open();

        _pool.Deliver(TestKeys.Wrap(_rig.Me, "live", Start));

        Assert.Single(_rig.Pipeline.Live);
        Assert.Equal(Cursor, _rig.Cursor);
        await DrainAsync();
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task FetchBacklogAsync_OlderPageAddsAContact_ReadsTheNewerPagesAgain()
    {
        Mail("ring", Start - 900);
        Flood(4_999, static index => Start - 500 + (index / 50));
        Mail("follow-up", Start - 100);
        var known = false;
        _rig.Pipeline.Remember = batch => [.. batch.Where(item => known || item.Rumor.Content == "ring").Select(static item => item.Wrap.Id!)];
        _rig.Pipeline.Adds = batch =>
        {
            var isNew = !known && batch.Any(static item => item.Rumor.Content == "ring");
            known |= isNew;
            return isNew;
        };

        await _rig.Loop.FetchAsync([Own], Token);
        await DrainAsync();

        Assert.Equal(["follow-up", "ring", "follow-up"], Delivered());
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task FetchBacklogAsync_MoreWrapsInOneSecondThanTheLimit_ReadsOnBeforeThatSecond()
    {
        Mail("oldest", Start - 900);
        Flood(5_100, static _ => Start - 500);

        await _rig.Loop.FetchAsync([Own], Token);
        await DrainAsync();

        Assert.Equal(["oldest"], Delivered());
        Assert.Single(_rig.Logs, static line => line == "phone: 5000 messages share one second; catch-up continues before it");
    }

    [Fact]
    public async Task FetchBacklogAsync_NoRelayAnswers_ReadsTheSamePageAgain()
    {
        Mail("oldest", Start - 900);
        Flood(5_000, static index => Start - 500 + (index / 50));
        await _rig.Loop.FetchAsync([Own], Token);
        _pool.AnswersEveryQuery = false;
        _pool.IsSilent = true;
        _pool.OnQuery = static (_, _, _) => ValueTask.FromResult<IReadOnlyList<NostrEvent>>([]);

        for (var read = 0; read < 5; read++)
            await _rig.Loop.FetchBacklogAsync(Token);

        Assert.True(_rig.Loop.HasBacklog);
        Assert.Equal(Cursor, _rig.Cursor);
        _pool.IsSilent = false;
        _pool.OnQuery = null;
        await DrainAsync();
        Assert.Equal(["oldest"], Delivered());
    }

    [Fact]
    public async Task FetchBacklogAsync_EmptyPageWhileOneRelayIsOffline_ReadsThePageThreeTimesAndThenGoesOn()
    {
        Flood(5_000, static index => Start - 500 + (index / 50));
        await _rig.Loop.FetchAsync([Own], Token);
        _pool.AnswersEveryQuery = false;
        _pool.OnQuery = static (_, _, _) => ValueTask.FromResult<IReadOnlyList<NostrEvent>>([]);

        await _rig.Loop.FetchBacklogAsync(Token);
        await _rig.Loop.FetchBacklogAsync(Token);
        Assert.True(_rig.Loop.HasBacklog);
        Assert.Equal(Cursor, _rig.Cursor);
        await _rig.Loop.FetchBacklogAsync(Token);

        Assert.False(_rig.Loop.HasBacklog);
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task FetchBacklogAsync_OneRelayDoesNotFinish_ReadsThePageThreeTimesAndThenGoesOn()
    {
        Flood(5_000, static index => Start - 500 + (index / 50));
        await _rig.Loop.FetchAsync([Own], Token);
        _pool.AnswersEveryQuery = false;
        await _rig.Loop.FetchBacklogAsync(Token);
        Mail("late answer", Start - 900);

        await _rig.Loop.FetchBacklogAsync(Token);

        Assert.Equal(["late answer"], Delivered());
        Assert.Equal(Cursor, _rig.Cursor);
        await _rig.Loop.FetchBacklogAsync(Token);
        Assert.False(_rig.Loop.HasBacklog);
        Assert.Equal(Start, _rig.Cursor);
    }

    [Fact]
    public async Task FetchAsync_FailsWhileABacklogIsOpen_StartsTheReadAgain()
    {
        Mail("oldest", Start - 900);
        Flood(5_000, static index => Start - 500 + (index / 50));
        await _rig.Loop.FetchAsync([Own], Token);
        _pool.OnQuery = static (_, _, _) => throw new IOException("relay down");
        await Assert.ThrowsAsync<IOException>(async () => await _rig.Loop.FetchAsync([Own], Token));
        _pool.OnQuery = null;
        var queries = _pool.Filters.Count;

        await DrainAsync();

        Assert.Null(_pool.Filters[queries].Until);
        Assert.Equal(["oldest"], Delivered());
    }
}
