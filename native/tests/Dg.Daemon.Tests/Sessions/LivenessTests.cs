using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Sessions;

public sealed class LivenessTests
{
    private static readonly ReapLimits Limits = new(1_000, 400);

    private static ReapSnapshot Snapshot(
        SessionState state = SessionState.Active,
        long lastActivityAt = 0,
        bool cliAttached = false,
        long? cliDetachedAt = null,
        bool exempt = false
    ) => new(state, 0, lastActivityAt, cliAttached, cliDetachedAt, exempt);

    [Fact]
    public void ShouldReapSession_IdleSessionExactlyTtlOld_IsReaped()
    {
        Assert.True(Liveness.ShouldReapSession(Snapshot(), 1_000, Limits));
    }

    [Fact]
    public void ShouldReapSession_OneMillisecondInsideTheTtl_IsKept()
    {
        Assert.False(Liveness.ShouldReapSession(Snapshot(), 999, Limits));
        Assert.False(Liveness.ShouldReapSession(Snapshot(lastActivityAt: 500), 1_499, Limits));
    }

    [Fact]
    public void Defaults_AreOneMinuteAgentGoneAndADayOfReattachGrace()
    {
        Assert.Equal(60_000, Liveness.DefaultAgentGoneMs);
        Assert.Equal(24L * 60 * 60 * 1000, Liveness.DefaultCliReattachGraceMs);
    }

    [Fact]
    public void ShouldReapSession_ClosedSession_IsNeverReaped()
    {
        Assert.False(Liveness.ShouldReapSession(Snapshot(SessionState.Closed), 10_000, Limits));
    }

    [Fact]
    public void ShouldReapSession_LiveCliOrExplicitExemption_IsKept()
    {
        Assert.False(Liveness.ShouldReapSession(Snapshot(cliAttached: true), 10_000, Limits));
        Assert.False(Liveness.ShouldReapSession(Snapshot(exempt: true), 10_000, Limits));
    }

    [Fact]
    public void ShouldReapSession_DetachedCli_IsReapedAtTheGraceBoundaryEvenAfterATouch()
    {
        var detached = Snapshot(cliDetachedAt: 1_000, lastActivityAt: 1_400);

        Assert.True(Liveness.ShouldReapSession(detached, 1_400, Limits));
        Assert.False(Liveness.ShouldReapSession(detached, 1_399, Limits));
    }

    private static ClaimSnapshot Claim(bool cliAttached = true, long? quietSince = 500, bool socketOpen = false) =>
        new(cliAttached, quietSince, socketOpen);

    [Fact]
    public void ShouldReleaseClaim_OpenSocketOrNeverQuietOrNotClaimed_KeepsTheClaim()
    {
        Assert.False(Liveness.ShouldReleaseClaim(Claim(socketOpen: true), 10_000, 1_000));
        Assert.False(Liveness.ShouldReleaseClaim(Claim(cliAttached: false), 10_000, 1_000));
        Assert.False(Liveness.ShouldReleaseClaim(Claim(quietSince: null), 10_000, 1_000));
    }

    [Fact]
    public void ShouldReleaseClaim_MeasuresTheGraceFromTheQuietClock()
    {
        Assert.False(Liveness.ShouldReleaseClaim(Claim(), 1_499, 1_000));
        Assert.True(Liveness.ShouldReleaseClaim(Claim(), 1_500, 1_000));
        Assert.True(Liveness.ShouldReleaseClaim(Claim(quietSince: 10), 10, 0));
    }

    [Fact]
    public void IsManuallyClearable_IdleAndGoneSessions_AreClearable()
    {
        Assert.True(Liveness.IsManuallyClearable(SessionState.Active, cliAttached: false));
    }

    [Fact]
    public void IsManuallyClearable_SessionADriverHolds_IsLeftAlone()
    {
        Assert.False(Liveness.IsManuallyClearable(SessionState.Active, cliAttached: true));
    }

    [Fact]
    public void IsManuallyClearable_ClosedSession_IsNotClearable()
    {
        Assert.False(Liveness.IsManuallyClearable(SessionState.Closed, cliAttached: false));
    }
}
