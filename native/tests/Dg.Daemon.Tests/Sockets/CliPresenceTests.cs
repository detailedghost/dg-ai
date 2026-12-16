using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sockets;

public sealed class CliPresenceTests
{
    private static SessionConfig Config { get; } =
        new()
        {
            SessionTtlMs = 1_000,
            AgentGoneMs = 400,
            CliReattachGraceMs = 1_000,
        };

    private static CliRig NewRig() => new(state => state with { Sessions = SessionsState.Empty with { Config = Config } });

    private static DateTimeOffset At(long ms) => TestStates.Epoch.AddMilliseconds(ms);

    private static void Sweep(CliRig rig, long atMs)
    {
        rig.Rig.Now = At(atMs);
        rig.Rig.Send(new SweepTick());
        rig.Absorb();
    }

    private static SessionRecord Live(CliRig rig, SessionRecord session) => rig.Rig.State.Sessions.Get(session.SessionId)!;

    [Fact]
    public void Sweep_SessionWithAnOpenCliSocket_IsNeitherDetachedNorReapedPastTheTtl()
    {
        using var rig = NewRig();
        var session = rig.Start();
        rig.Open(session);

        Sweep(rig, 50_000);

        Assert.Equal(SessionState.Active, Live(rig, session).State);
        Assert.True(Live(rig, session).CliAttached);
        Assert.Empty(rig.Rig.Messages.OfType<AgentGone>());
    }

    [Fact]
    public void Sweep_AfterTheLastCliSocketClosed_DetachesAfterTheGraceAndReapsAfterAgentGoneMs()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        rig.Rig.Now = At(100);
        rig.Close(cli);
        Assert.Equal(At(100).ToUnixTimeMilliseconds(), Live(rig, session).CliQuietSince);

        Sweep(rig, 1_099);
        Assert.True(Live(rig, session).CliAttached);
        Sweep(rig, 1_100);
        Assert.False(Live(rig, session).CliAttached);
        Assert.Single(rig.Rig.Messages.OfType<AgentGone>());

        Sweep(rig, 1_499);
        Assert.Equal(SessionState.Active, Live(rig, session).State);
        Sweep(rig, 1_500);
        Assert.Equal(SessionState.Closed, Live(rig, session).State);
    }

    [Fact]
    public void Sweep_CliReattachesInsideTheGrace_GivesNoAgentGoneAndNoStatusEvent()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var first = rig.Open(session);
        rig.Rig.Now = At(100);
        rig.Close(first);
        rig.Rig.Now = At(500);
        rig.Open(session);

        Sweep(rig, 1_500);
        Sweep(rig, 5_000);

        Assert.Empty(rig.Rig.Messages.OfType<AgentGone>());
        Assert.Null(Live(rig, session).CliQuietSince);
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM status_events"));
    }

    [Fact]
    public void Close_OtherCliSocketHoldsTheCapability_RaisesNoQuiet()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var first = rig.Open(session);
        var second = rig.Open(session);
        var changed = rig.Rig.Messages.OfType<SessionsChanged>().Count();

        rig.Close(first);

        Assert.Null(Live(rig, session).CliQuietSince);
        Assert.Equal(changed, rig.Rig.Messages.OfType<SessionsChanged>().Count());

        rig.Close(second);

        Assert.NotNull(Live(rig, session).CliQuietSince);
        Assert.Equal(changed + 1, rig.Rig.Messages.OfType<SessionsChanged>().Count());
    }

    [Fact]
    public void AgentCall_AttachProgressAndQuiet_GiveSessionListFramesAroundTheProgressFrame()
    {
        using var rig = NewRig();
        var session = rig.Start();
        var page = rig.Sockets.OpenPage(session);
        var mark = rig.Sockets.Sent(page).Count;

        var cli = rig.Open(session);
        rig.Send(cli, "cli-progress", new JsonObject { ["state"] = "running" });
        rig.Close(cli);

        var types = rig.Sockets.SentTypes(page).Skip(mark).ToList();
        Assert.Equal(["session-list", "progress", "session-list"], types);
        var first = rig.Sockets.Sent(page).Skip(mark).First();
        Assert.Equal("cli", first.GetProperty("sessions")[0].GetProperty("presence").GetString());
    }

    [Fact]
    public void Sweep_AgentMessagePastTheRetentionWindow_IsPrunedWithTheBunLogLine()
    {
        using var rig = NewRig();
        var sender = rig.Open(rig.Start("alpha"));
        rig.Send(sender, "cli-send", new JsonObject { ["body"] = "old", ["to"] = "beta" });
        Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM agent_messages"));

        Sweep(rig, 8L * 24 * 3_600_000);

        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM agent_messages"));
        Assert.Contains("pruned 1 agent message(s) past the 7-day retention window", rig.Rig.LogLines);
    }

    [Fact]
    public void Sweep_AgentMessageInsideTheRetentionWindow_IsKeptAndNothingIsLogged()
    {
        using var rig = NewRig();
        var sender = rig.Open(rig.Start("alpha"));
        rig.Send(sender, "cli-send", new JsonObject { ["body"] = "fresh", ["to"] = "beta" });

        Sweep(rig, 6L * 24 * 3_600_000);

        Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM agent_messages"));
        Assert.DoesNotContain(rig.Rig.LogLines, line => line.Contains("agent message(s)", StringComparison.Ordinal));
    }
}
