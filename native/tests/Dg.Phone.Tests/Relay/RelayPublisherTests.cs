using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

public sealed class RelayPublisherTests
{
    private const string Card = "wss://card.example";
    private const string Own = "wss://own.example";
    private const string TimedOut = "publish timed out";

    private static readonly NostrEvent Probe = Wrapped("hi");

    private readonly ManualTime _time = new();
    private readonly FakePool _pool = new();

    private static NostrEvent Wrapped(string text) =>
        new()
        {
            Id = $"{text.PadRight(64, '0')}"[..64],
            Pubkey = new string('b', 64),
            CreatedAt = 1,
            Kind = 1059,
            Tags =
            [
                ["p", new string('c', 64)],
            ],
            Content = text,
            Sig = new string('d', 128),
        };

    private Task<PublishReport> Publish(
        PublishOptions? options = null,
        NostrEvent? value = null,
        params string[] relays
    ) =>
        RelayPublisher
            .PublishAsync(
                _pool,
                relays.Length == 0 ? [Card] : relays,
                value ?? Probe,
                options,
                _time,
                TestContext.Current.CancellationToken
            )
            .AsTask();

    private static PublishOptions NoQuery(long confirmMs = 50) =>
        new() { ConfirmMs = confirmMs, ConfirmById = false };

    private void Reply(string relay, PublishAck ack)
    {
        var previous = _pool.Ack;
        _pool.Ack = (target, value) =>
            target == relay ? ValueTask.FromResult(ack) : previous(target, value);
    }

    [Fact]
    public async Task PublishAsync_SlowOkInsideTheWindow_CountsItAsOkWithoutAnIdQuery()
    {
        _pool.Ack = async (_, _) =>
        {
            await Task.Delay(
                TimeSpan.FromMilliseconds(30),
                _time,
                TestContext.Current.CancellationToken
            );
            return new PublishAck(true);
        };
        var publishing = Publish(NoQuery(200));

        await _time.DriveAsync(publishing);
        var report = await publishing;

        Assert.Equal([Card], report.Ok);
        Assert.Empty(report.Unconfirmed);
        Assert.Empty(report.Failed);
        Assert.Empty(_pool.Filters);
        Assert.True(report.ShouldSaveOutgoing);
    }

    [Fact]
    public async Task PublishAsync_TimeoutThenTheRelayHoldsTheEvent_UpgradesToOk()
    {
        Reply(Card, new PublishAck(false, TimedOut));
        _pool.Events.Add(Probe);

        var report = await Publish(new PublishOptions { ConfirmMs = 1000, ReqTimeoutMs = 50 });

        Assert.Equal([Card], report.Ok);
        Assert.Empty(report.Unconfirmed);
        Assert.Equal([Probe.Id!], _pool.Filters[^1].Ids);
        Assert.Equal([Card], _pool.Queried[^1]);
    }

    [Fact]
    public async Task PublishAsync_TimeoutAndEventNotStored_StaysUnconfirmedBesideAnExplicitRejection()
    {
        Reply(Card, new PublishAck(false, TimedOut));
        Reply(Own, new PublishAck(false, "blocked"));

        var report = await Publish(
            new PublishOptions { ConfirmMs = 40, ReqTimeoutMs = 20 },
            null,
            Card,
            Own
        );

        Assert.Equal([Card], report.Unconfirmed);
        Assert.Equal([new RelayFailure(Own, "blocked")], report.Failed);
        Assert.Empty(report.Ok);
        Assert.True(report.ShouldSaveOutgoing);
        Assert.Single(_pool.Queried);
    }

    [Fact]
    public async Task PublishAsync_Rejection_IsNotQueriedByIdAndIsNotSaved()
    {
        Reply(Card, new PublishAck(false, "blocked"));

        var report = await Publish(new PublishOptions { ConfirmMs = 50 });

        Assert.Equal([new RelayFailure(Card, "blocked")], report.Failed);
        Assert.Empty(report.Ok);
        Assert.False(report.ShouldSaveOutgoing);
        Assert.Empty(_pool.Queried);
    }

    [Theory]
    [InlineData("bad\nreason", "bad reason")]
    [InlineData("timeout please", "timeout please")]
    [InlineData("  \n  ", "rejected")]
    [InlineData("a\n\nb", "a b")]
    [InlineData("plain-reason", "plain-reason")]
    public async Task PublishAsync_RejectionReason_IsFlattenedAndNeverEmpty(
        string raw,
        string reason
    )
    {
        Reply(Card, new PublishAck(false, raw));

        var report = await Publish(NoQuery());

        Assert.Equal([new RelayFailure(Card, reason)], report.Failed);
        Assert.Empty(report.Unconfirmed);
    }

    [Fact]
    public async Task PublishAsync_LongReason_IsClippedToTwoHundredCharacters()
    {
        Reply(Card, new PublishAck(false, new string('x', 250)));

        var clipped = await Publish(NoQuery());
        Reply(Card, new PublishAck(false, new string('y', 200)));
        var kept = await Publish(NoQuery());

        Assert.Equal(200, clipped.Failed[0].Reason.Length);
        Assert.Equal(new string('y', 200), kept.Failed[0].Reason);
    }

    [Theory]
    [InlineData("Publish Timed Out")]
    [InlineData("  timeout  ")]
    [InlineData("timeout")]
    public async Task PublishAsync_TimeoutWording_IsUnconfirmedNotRejected(string raw)
    {
        Reply(Card, new PublishAck(false, raw));

        var report = await Publish(NoQuery());

        Assert.Equal([Card], report.Unconfirmed);
        Assert.Empty(report.Failed);
        Assert.Equal([new RelayResult(Card, RelayStatus.Unconfirmed, "timeout")], report.Results);
    }

    [Fact]
    public async Task PublishAsync_IdQueryFindsADifferentEvent_StaysUnconfirmed()
    {
        Reply(Card, new PublishAck(false, TimedOut));
        _pool.OnQuery = (_, _, _) =>
            ValueTask.FromResult<IReadOnlyList<NostrEvent>>([Wrapped("other")]);

        var report = await Publish(new PublishOptions { ConfirmMs = 50, ReqTimeoutMs = 50 });

        Assert.Equal([Card], report.Unconfirmed);
        Assert.Empty(report.Ok);
    }

    [Fact]
    public async Task PublishAsync_IdQueryThrows_StaysUnconfirmed()
    {
        Reply(Card, new PublishAck(false, TimedOut));
        _pool.OnQuery = (_, _, _) => throw new InvalidOperationException("req failed");

        var report = await Publish(new PublishOptions { ConfirmMs = 50, ReqTimeoutMs = 50 });

        Assert.Equal([Card], report.Unconfirmed);
        Assert.Empty(report.Ok);
    }

    [Fact]
    public async Task PublishAsync_IdQueryStillInFlightAtTheReqBound_StaysUnconfirmed()
    {
        Reply(Card, new PublishAck(false, TimedOut));
        _pool.OnQuery = async (_, _, ct) =>
        {
            await Task.Delay(TimeSpan.FromMilliseconds(250), _time, ct);
            return [Probe];
        };
        var publishing = Publish(new PublishOptions { ConfirmMs = 20, ReqTimeoutMs = 30 });
        var bound = TimeSpan.FromMilliseconds(30);

        await _time.WaitForTimerAsync(bound);
        _time.Advance(bound);
        var report = await publishing;

        Assert.Equal([Card], report.Unconfirmed);
        Assert.Empty(report.Ok);
    }

    [Theory]
    [InlineData(80, 80)]
    [InlineData(10_000, 2_000)]
    public async Task PublishAsync_NoReqBound_UsesTheShorterOfTwoSecondsAndTheConfirmWindow(
        long confirmMs,
        long expectedMs
    )
    {
        Reply(Card, new PublishAck(false, TimedOut));

        await Publish(new PublishOptions { ConfirmMs = confirmMs });

        Assert.Equal(TimeSpan.FromMilliseconds(expectedMs), _pool.Waits[^1]);
    }

    [Fact]
    public async Task PublishAsync_NoOptions_UsesTheTenSecondWindowAndAsksByIdOnATimeout()
    {
        Reply(Card, new PublishAck(false, TimedOut));

        var report = await RelayPublisher.PublishAsync(
            _pool,
            [Card],
            Probe,
            null,
            _time,
            TestContext.Current.CancellationToken
        );

        Assert.Equal([Card], report.Unconfirmed);
        Assert.Single(_pool.Queried);
    }

    [Fact]
    public async Task PublishAsync_NoRelays_ReportsNothingAndIsNotSaved()
    {
        var report = await RelayPublisher.PublishAsync(
            _pool,
            [],
            Probe,
            null,
            _time,
            TestContext.Current.CancellationToken
        );

        Assert.Empty(report.Results);
        Assert.False(report.ShouldSaveOutgoing);
    }

    [Fact]
    public async Task PublishAsync_ResultsKeepTheRelayOrder()
    {
        Reply(Own, new PublishAck(false, "blocked"));

        var report = await Publish(NoQuery(), null, Own, Card);

        Assert.Equal(
            [
                new RelayResult(Own, RelayStatus.Rejected, "blocked"),
                new RelayResult(Card, RelayStatus.Ok),
            ],
            report.Results
        );
    }
}
