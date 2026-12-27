using Dg.Phone.Direct;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Direct;

public sealed class LinkSeenTests
{
    [Fact]
    public async Task Admit_WhileCatchUpStoresTheSameWrap_WaitsAndDoesNotAdmitAgain()
    {
        var token = TestContext.Current.CancellationToken;
        var key = TestKeys.New();
        var wrap = TestKeys.Wrap(key, "once", ManualTime.Start);
        var seen = new LinkSeen();
        var storing = new TaskCompletionSource();
        using var release = new ManualResetEventSlim();
        var admitted = 0;
        var catchUp = Task.Run(
            () =>
                seen.AdmitCaught(
                    [new OpenedWrap(wrap, Nip59.Unwrap(wrap, [key]).Rumor!, key)],
                    _ =>
                    {
                        storing.SetResult();
                        release.Wait(token);
                        return new CaughtUp([wrap.Id!], [wrap.Id!]);
                    }
                ),
            token
        );
        await storing.Task.WaitAsync(TimeSpan.FromSeconds(10), token);

        var link = Task.Run(
            () =>
                seen.Admit(
                    wrap.Id!,
                    () =>
                    {
                        admitted++;
                        return LiveVerdict.Admitted;
                    },
                    static () => true
                ),
            token
        );
        await Task.Delay(100, token);
        Assert.False(link.IsCompleted);
        release.Set();

        Assert.True((await link.WaitAsync(TimeSpan.FromSeconds(10), token)).Accepted);
        await catchUp;
        Assert.Equal(0, admitted);
    }

    [Fact]
    public void Admit_HeldWrapRetriedAfterItsPendingRowWasEvicted_IsJudgedAgainAndRefused()
    {
        var seen = new LinkSeen();
        var calls = 0;

        var first = seen.Admit("held", () => { calls++; return LiveVerdict.Held; }, static () => false);
        var second = seen.Admit("held", () => { calls++; return LiveVerdict.Rejected; }, static () => false);

        Assert.True(first.Accepted);
        Assert.False(second.Accepted);
        Assert.Equal(2, calls);
    }

    [Fact]
    public void Admit_KnownWrapRetried_IsSkippedWithoutAnotherJudgment()
    {
        var seen = new LinkSeen();
        var calls = 0;

        seen.Admit("control", () => { calls++; return LiveVerdict.Known; }, static () => false);
        var second = seen.Admit("control", () => { calls++; return LiveVerdict.Rejected; }, static () => false);

        Assert.True(second.Accepted);
        Assert.Equal(1, calls);
    }
}
