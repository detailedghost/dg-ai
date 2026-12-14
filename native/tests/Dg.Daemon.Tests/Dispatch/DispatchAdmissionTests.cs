using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

public sealed class DispatchAdmissionTests
{
    private static DispatchState Fill(int runs)
    {
        var state = DispatchState.Empty;
        for (var i = 0; i < runs; i++)
        {
            var admitted = DispatchAdmission.TryAdmitDaemonWide(state);
            Assert.True(admitted.Ok);
            state = admitted.State;
        }
        return state;
    }

    [Fact]
    public void TryAdmitDaemonWide_UnderTheCap_CountsTheRun()
    {
        var admitted = DispatchAdmission.TryAdmitDaemonWide(Fill(DispatchLimits.MaxConcurrentDaemonWide - 1));

        Assert.True(admitted.Ok);
        Assert.Null(admitted.Reason);
        Assert.Equal(DispatchLimits.MaxConcurrentDaemonWide, admitted.State.DaemonInFlight);
    }

    [Fact]
    public void TryAdmitDaemonWide_NinthConcurrentRun_IsRefusedWithTheBunReasonAndKeepsTheCount()
    {
        var full = Fill(DispatchLimits.MaxConcurrentDaemonWide);

        var refused = DispatchAdmission.TryAdmitDaemonWide(full);

        Assert.False(refused.Ok);
        Assert.Equal("daemon is at capacity (max 8 concurrent invocations)", refused.Reason);
        Assert.Equal(full, refused.State);
    }

    [Fact]
    public void ReleaseDaemonWide_FreesASlotForTheNextRun()
    {
        var released = DispatchAdmission.ReleaseDaemonWide(Fill(DispatchLimits.MaxConcurrentDaemonWide));

        Assert.Equal(DispatchLimits.MaxConcurrentDaemonWide - 1, released.DaemonInFlight);
        Assert.True(DispatchAdmission.TryAdmitDaemonWide(released).Ok);
    }

    [Fact]
    public void ReleaseDaemonWide_WithNothingInFlight_StaysAtZero()
    {
        Assert.Equal(0, DispatchAdmission.ReleaseDaemonWide(DispatchState.Empty).DaemonInFlight);
    }

    private static readonly ResolvedLimits Limits = DispatchLimits.Resolve(null);

    private static ResolvedLimits With(double perSession, double perMinute) => Limits with { MaxConcurrentPerSession = perSession, MaxInvocationsPerMinute = perMinute };

    [Fact]
    public void TryAdmit_UnderEveryLimit_CountsTheSessionTheDaemonAndTheTimeStamp()
    {
        var admitted = DispatchAdmission.TryAdmit(DispatchState.Empty, "s1", "tool", Limits, 1_000);

        Assert.True(admitted.Ok);
        Assert.Equal(1, admitted.State.SessionInFlight["s1"]);
        Assert.Equal(1, admitted.State.DaemonInFlight);
        Assert.Equal([1_000L], admitted.State.Stamps[new RateKey("s1", "tool")]);
    }

    [Fact]
    public void TryAdmit_AtThePerMinuteRate_RefusesWithTheBunTextUntilTheOldestStampLeavesTheWindow()
    {
        var limits = With(10, 2);
        var state = DispatchAdmission.TryAdmit(DispatchState.Empty, "s1", "tool", limits, 0).State;
        state = DispatchAdmission.Release(DispatchAdmission.TryAdmit(state, "s1", "tool", limits, 10_000).State, "s1");
        state = DispatchAdmission.Release(state, "s1");

        var refused = DispatchAdmission.TryAdmit(state, "s1", "tool", limits, 59_999);
        var afterWindow = DispatchAdmission.TryAdmit(refused.State, "s1", "tool", limits, 60_001);

        Assert.False(refused.Ok);
        Assert.Equal("rate limit exceeded: more than 2 invocations per minute for \"tool\"", refused.Reason);
        Assert.True(afterWindow.Ok);
    }

    [Fact]
    public void TryAdmit_RateOfOneLabel_DoesNotCountAnotherLabelOrAnotherSession()
    {
        var limits = With(10, 1);
        var state = DispatchAdmission.TryAdmit(DispatchState.Empty, "s1", "tool", limits, 0).State;

        Assert.True(DispatchAdmission.TryAdmit(state, "s1", "other", limits, 1).Ok);
        Assert.True(DispatchAdmission.TryAdmit(state, "s2", "tool", limits, 1).Ok);
    }

    [Fact]
    public void TryAdmit_AtThePerSessionLimit_RefusesWithTheBunTextAndAdmitsAnotherSession()
    {
        var limits = With(1, 60);
        var state = DispatchAdmission.TryAdmit(DispatchState.Empty, "s1", "a", limits, 0).State;

        var refused = DispatchAdmission.TryAdmit(state, "s1", "b", limits, 1);

        Assert.False(refused.Ok);
        Assert.Equal("too many concurrent invocations for this session (max 1)", refused.Reason);
        Assert.True(DispatchAdmission.TryAdmit(state, "s2", "b", limits, 1).Ok);
        Assert.True(DispatchAdmission.TryAdmit(DispatchAdmission.Release(state, "s1"), "s1", "b", limits, 1).Ok);
    }

    [Fact]
    public void TryAdmit_AtTheDaemonWideCap_RefusesWithTheCapacityTextAndAddsNoStamp()
    {
        var full = Fill(DispatchLimits.MaxConcurrentDaemonWide);

        var refused = DispatchAdmission.TryAdmit(full, "s1", "tool", Limits, 5);

        Assert.False(refused.Ok);
        Assert.Equal("daemon is at capacity (max 8 concurrent invocations)", refused.Reason);
        Assert.Empty(refused.State.Stamps);
        Assert.Equal(DispatchLimits.MaxConcurrentDaemonWide, refused.State.DaemonInFlight);
    }

    [Fact]
    public void TryAdmit_SweepAfterTheWindow_DropsLabelsWhoseStampsAreAllOld()
    {
        var limits = With(10, 60);
        var state = DispatchAdmission.TryAdmit(DispatchState.Empty, "s1", "old", limits, 0).State;
        state = DispatchAdmission.TryAdmit(state, "s1", "fresh", limits, 50_000).State;

        var swept = DispatchAdmission.TryAdmit(state, "s1", "fresh", limits, DispatchLimits.RateWindowMs + 1).State;

        Assert.False(swept.Stamps.ContainsKey(new RateKey("s1", "old")));
        Assert.Equal(2, swept.Stamps[new RateKey("s1", "fresh")].Count);
        Assert.Equal(DispatchLimits.RateWindowMs + 1, swept.LastSweep);
    }

    [Fact]
    public void Release_LastRunOfASession_RemovesTheSessionEntryAndNeverGoesBelowZero()
    {
        var admitted = DispatchAdmission.TryAdmit(DispatchState.Empty, "s1", "tool", Limits, 0).State;

        var released = DispatchAdmission.Release(admitted, "s1");
        var again = DispatchAdmission.Release(released, "s1");

        Assert.False(released.SessionInFlight.ContainsKey("s1"));
        Assert.Equal(0, released.DaemonInFlight);
        Assert.Equal(0, again.DaemonInFlight);
    }
}
