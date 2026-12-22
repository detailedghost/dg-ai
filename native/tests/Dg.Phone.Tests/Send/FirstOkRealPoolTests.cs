using System.Diagnostics;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send;

public sealed class FirstOkRealPoolTests
{
    private static CancellationToken Ct => TestContext.Current.CancellationToken;

    [Fact]
    public async Task PublishAsync_SilentRelayAtTheGraceLimit_IsUnconfirmedAndTheSharedConnectionStaysUp()
    {
        await using var answering = new FakeRelay();
        await using var silent = new FakeRelay { Ok = OkMode.Silent };
        await using var pool = new RelayPool(TimeProvider.System);
        List<string> pushed = [];
        var subscription = pool.Subscribe(
            [silent.Url],
            new RelayFilter { Kinds = [1059] },
            value =>
            {
                lock (pushed)
                    pushed.Add(value.Id!);
            }
        );
        await silent.WaitUntilAsync(() => silent.Reqs.Count == 1, "the subscription reached the silent relay");
        var recipient = TestKeys.New("grace-recipient");
        var wrap = TestKeys.Wrap(recipient, "hello", 1_800_000_000);
        var clock = Stopwatch.StartNew();

        var report = await RelayPublisher.PublishAsync(
            pool,
            [answering.Url, silent.Url],
            wrap,
            new PublishOptions { FirstOkGraceMs = RelayPublisher.FirstOkGraceMs, FirstOkFrom = [answering.Url, silent.Url] },
            TimeProvider.System,
            Ct
        );

        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(5), $"took {clock.Elapsed}");
        Assert.Equal([answering.Url], report.Ok);
        Assert.Equal([silent.Url], report.Unconfirmed);
        Assert.Equal("grace", report.Results[1].Reason);
        Assert.Contains(wrap.Id!, silent.PublishedIds);
        Assert.Equal(1, silent.Open);
        var later = TestKeys.Wrap(recipient, "later", 1_800_000_001);
        silent.Push(later);
        await silent.WaitUntilAsync(() => pushed.Contains(later.Id!), "the subscription still receives");
        subscription.Close();
    }
}
