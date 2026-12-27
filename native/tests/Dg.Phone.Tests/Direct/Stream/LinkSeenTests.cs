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
                        return new CaughtUp([wrap.Id!], [wrap.Id!], []);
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

    [Fact]
    public void AdmitRelayed_ControlHandledByALink_IsNotHandledAgain()
    {
        var seen = new LinkSeen();
        var calls = 0;
        seen.Admit("control", () => { calls++; return LiveVerdict.Known; }, static () => false);

        var relayed = seen.AdmitRelayed("control", () => { calls++; return LiveVerdict.Known; });

        Assert.Equal(LiveVerdict.Known, relayed);
        Assert.Equal(1, calls);
    }

    [Fact]
    public void AdmitCaught_ControlHandledByALink_IsRememberedAndNotHandledAgain()
    {
        var key = TestKeys.New();
        var wrap = TestKeys.Wrap(key, "control", ManualTime.Start);
        var seen = new LinkSeen();
        seen.Admit(wrap.Id!, static () => LiveVerdict.Known, static () => false);
        IReadOnlyList<OpenedWrap>? judged = null;

        var caught = seen.AdmitCaught(
            [new OpenedWrap(wrap, Nip59.Unwrap(wrap, [key]).Rumor!, key)],
            rest =>
            {
                judged = rest;
                return new CaughtUp([], [], []);
            }
        );

        Assert.Empty(judged!);
        Assert.Equal([wrap.Id!], caught.Remembered);
    }

    [Fact]
    public void Admit_ControlHandledByCatchUp_IsNotHandledAgain()
    {
        var key = TestKeys.New();
        var wrap = TestKeys.Wrap(key, "control", ManualTime.Start);
        var seen = new LinkSeen();
        var calls = 0;
        seen.AdmitCaught(
            [new OpenedWrap(wrap, Nip59.Unwrap(wrap, [key]).Rumor!, key)],
            _ => new CaughtUp([wrap.Id!], [], [wrap.Id!])
        );

        var linked = seen.Admit(
            wrap.Id!,
            () => { calls++; return LiveVerdict.Known; },
            static () => false
        );

        Assert.True(linked.Accepted);
        Assert.Equal(0, calls);
    }

    [Fact]
    public void Admit_SkippedWrapOfCatchUp_IsJudged()
    {
        var key = TestKeys.New();
        var wrap = TestKeys.Wrap(key, "held", ManualTime.Start);
        var seen = new LinkSeen();
        seen.AdmitCaught(
            [new OpenedWrap(wrap, Nip59.Unwrap(wrap, [key]).Rumor!, key)],
            _ => new CaughtUp([wrap.Id!], [], [])
        );

        var linked = seen.Admit(wrap.Id!, static () => LiveVerdict.Rejected, static () => false);

        Assert.False(linked.Accepted);
    }

    [Fact]
    public void Admit_LinkControlReplayedAfterManyRelayControls_IsNotHandledAgain()
    {
        var seen = new LinkSeen();
        var calls = 0;
        LiveVerdict Judge() { calls++; return LiveVerdict.Known; }
        seen.Admit("control", Judge, static () => false);
        for (var i = 0; i < Seen.IdLimit; i++)
            seen.AdmitRelayed($"relay-{i}", static () => LiveVerdict.Known);

        var again = seen.Admit("control", Judge, static () => false);

        Assert.True(again.Accepted);
        Assert.Equal(1, calls);
    }

    [Fact]
    public void AdmitRelayed_ControlHandledByARelay_IsJudgedAgainForARelayAndNotForALink()
    {
        var seen = new LinkSeen();
        var calls = 0;
        LiveVerdict Judge() { calls++; return LiveVerdict.Known; }

        seen.AdmitRelayed("control", Judge);
        seen.AdmitRelayed("control", Judge);
        var linked = seen.Admit("control", Judge, static () => false);

        Assert.True(linked.Accepted);
        Assert.Equal(2, calls);
    }
}
