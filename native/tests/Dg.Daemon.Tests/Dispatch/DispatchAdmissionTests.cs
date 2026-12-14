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
}
