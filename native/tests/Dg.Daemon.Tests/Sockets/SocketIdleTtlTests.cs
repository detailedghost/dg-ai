using Dg.Daemon.Sessions;
using Dg.Daemon.Serve;

namespace Dg.Daemon.Tests.Sockets;

public sealed class SocketIdleTtlTests
{
    private static TimeSpan Ttl(SocketRig rig) => TimeSpan.FromMilliseconds(rig.State.Sessions.Config.IdleTtlMs);

    private static bool Exits(SocketRig rig) => rig.Rig.EffectsOf<Raise>().Any(raise => raise.Message is ShutdownRequested { Signal: "idle" });

    [Fact]
    public void SocketOpened_CancelsTheIdleTimerBecauseTheDaemonIsNoLongerIdle()
    {
        using var rig = new SocketRig();
        rig.Rig.Send(new Started());
        rig.Rig.Clear();

        rig.Open();

        Assert.Contains(rig.Rig.EffectsOf<CancelTimer>(), cancel => cancel.Key == SessionsReducer.IdleKey);
        Assert.DoesNotContain(rig.Rig.EffectsOf<StartTimer>(), start => start.Key == SessionsReducer.IdleKey);
        Assert.False(IdleInputs.Of(rig.State).IsIdle);
    }

    [Fact]
    public void IdleTimer_FiringWhileASocketIsOpen_DoesNotExitTheDaemon()
    {
        using var rig = new SocketRig();
        rig.Rig.Send(new Started());
        rig.Open();
        rig.Rig.Now = TestStates.Epoch + Ttl(rig) + TimeSpan.FromSeconds(1);

        rig.Rig.Send(new TimerFired(SessionsReducer.IdleKey));

        Assert.False(Exits(rig));
    }

    [Fact]
    public void SocketClosed_WithNothingElseHeld_ArmsTheFullIdleWindowAgain()
    {
        using var rig = new SocketRig();
        rig.Rig.Send(new Started());
        var id = rig.Open();
        rig.Rig.Now = TestStates.Epoch + TimeSpan.FromHours(1);
        rig.Rig.Clear();

        rig.Close(id);

        var start = Assert.Single(rig.Rig.EffectsOf<StartTimer>(), found => found.Key == SessionsReducer.IdleKey);
        Assert.Equal(Ttl(rig), start.Due);
        Assert.Equal(rig.Rig.Now.ToUnixTimeMilliseconds() + rig.State.Sessions.Config.IdleTtlMs, rig.State.Sessions.IdleDueAt);
    }

    [Fact]
    public void IdleTimer_AfterTheLastSocketClosedAndTheWindowElapsed_ExitsTheDaemon()
    {
        using var rig = new SocketRig();
        rig.Rig.Send(new Started());
        var id = rig.Open();
        rig.Close(id);
        rig.Rig.Now = TestStates.Epoch + Ttl(rig) + TimeSpan.FromSeconds(1);

        rig.Rig.Send(new TimerFired(SessionsReducer.IdleKey));

        Assert.True(Exits(rig));
    }

    [Fact]
    public void SocketClosed_WhileAnotherSocketStaysOpen_DoesNotArmTheIdleTimer()
    {
        using var rig = new SocketRig();
        rig.Rig.Send(new Started());
        rig.Open();
        var second = rig.Open();
        rig.Rig.Clear();

        rig.Close(second);

        Assert.DoesNotContain(rig.Rig.EffectsOf<StartTimer>(), start => start.Key == SessionsReducer.IdleKey);
    }
}
