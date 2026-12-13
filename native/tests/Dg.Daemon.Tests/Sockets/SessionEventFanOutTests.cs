using Dg.Daemon.Sessions;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Sockets;

public sealed class SessionEventFanOutTests
{
    private sealed record Peers(SocketRig Rig, SessionRecord Session, long Page, long BarePage, long Extension, long BareExtension) : IDisposable
    {
        public void Dispose() => Rig.Dispose();
    }

    private static Peers Setup()
    {
        var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var barePage = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);
        var extension = rig.OpenExtension(session);
        var bareExtension = rig.OpenExtension();
        return new Peers(rig, session, page, barePage, extension, bareExtension);
    }

    private static int Closed(SocketRig rig, long id) => rig.CountOf(id, "session-closed");

    [Fact]
    public void SessionClosed_ForAnotherReason_TellsEveryCapableSocketAndEachExtensionPeerExactlyOnce()
    {
        using var peers = Setup();

        peers.Rig.Rig.Send(new SessionClosed(peers.Session.SessionId, CloseReason.Canvas));

        Assert.Equal(1, Closed(peers.Rig, peers.Page));
        Assert.Equal(1, Closed(peers.Rig, peers.Extension));
        Assert.Equal(1, Closed(peers.Rig, peers.BareExtension));
        Assert.Equal(0, Closed(peers.Rig, peers.BarePage));
    }

    [Fact]
    public void SessionClosed_FrameCarriesTheSessionIdAndProtocolVersion()
    {
        using var peers = Setup();

        peers.Rig.Rig.Send(new SessionClosed(peers.Session.SessionId, CloseReason.Cli));

        var frame = peers.Rig.Sent(peers.Page).Last(found => found.GetProperty("type").GetString() == "session-closed");
        Assert.Equal(peers.Session.SessionId, frame.GetProperty("sessionId").GetString());
        Assert.Equal(1, frame.GetProperty("protocolVersion").GetInt32());
        Assert.Equal(3, frame.EnumerateObject().Count());
    }

    [Fact]
    public void SessionClosed_DeletesTheCapabilityOnEachSocketThatHeldIt()
    {
        using var peers = Setup();

        peers.Rig.Rig.Send(new SessionClosed(peers.Session.SessionId, CloseReason.Cli));

        Assert.False(peers.Rig.State.Sockets.Get(peers.Page)!.HasCapability(peers.Session.SessionId));
        Assert.False(peers.Rig.State.Sockets.Get(peers.Extension)!.HasCapability(peers.Session.SessionId));
    }

    [Fact]
    public void SessionClosed_ForDaemonShutdown_TellsAPageWithTheCapabilityButNotAnExtensionPeer()
    {
        using var peers = Setup();

        peers.Rig.Rig.Send(new SessionClosed(peers.Session.SessionId, CloseReason.DaemonShutdown));

        Assert.Equal(1, Closed(peers.Rig, peers.Page));
        Assert.Equal(0, Closed(peers.Rig, peers.Extension));
        Assert.Equal(0, Closed(peers.Rig, peers.BareExtension));
        Assert.Equal(0, Closed(peers.Rig, peers.BarePage));
    }

    [Fact]
    public void SessionClosed_ForDaemonShutdown_StillDeletesTheCapabilityOfTheExtensionPeer()
    {
        using var peers = Setup();

        peers.Rig.Rig.Send(new SessionClosed(peers.Session.SessionId, CloseReason.DaemonShutdown));

        Assert.False(peers.Rig.State.Sockets.Get(peers.Extension)!.HasCapability(peers.Session.SessionId));
    }

    [Fact]
    public void SessionClosed_NeverReachesAPageThatHoldsNoCapabilityOrAStaleExtensionSocket()
    {
        using var rig = new SocketRig(pinned: "moz-extension://abc-123");
        var session = rig.Rig.StartSession();
        var stale = rig.Open(origin: "moz-extension://old");

        rig.Rig.Send(new SessionClosed(session.SessionId, CloseReason.Canvas));

        Assert.Equal(0, rig.CountOf(stale, "session-closed"));
    }

    private static void WalkShutdownTo(SocketRig rig, ShutdownStage target)
    {
        rig.Rig.Send(new ShutdownRequested("SIGTERM"));
        for (var step = 0; step < 16 && rig.State.Shutdown.Stage is { } stage && stage != target; step++)
            rig.Rig.Send(new ShutdownStageDone(stage));
    }

    [Fact]
    public void Shutdown_CloseSessionsStage_WaitsForTheSessionClosedSendsToComplete()
    {
        using var peers = Setup();

        WalkShutdownTo(peers.Rig, ShutdownStage.CloseSessions);

        var keys = peers.Rig.Rig.EffectsOf<SendFrame>().Where(send => send.CompletionKey is not null).Select(send => send.CompletionKey!.Value).ToList();
        Assert.NotEmpty(keys);
        Assert.Equal(keys.Count, keys.Distinct().Count());
        Assert.Equal(ShutdownStage.CloseSessions, peers.Rig.State.Shutdown.Stage);
        foreach (var key in keys.Take(keys.Count - 1))
            peers.Rig.Rig.Send(new SendCompleted(key));
        Assert.Equal(ShutdownStage.CloseSessions, peers.Rig.State.Shutdown.Stage);
        peers.Rig.Rig.Send(new SendCompleted(keys[^1]));
        Assert.NotEqual(ShutdownStage.CloseSessions, peers.Rig.State.Shutdown.Stage);
    }

    [Fact]
    public void Shutdown_CloseSessionsStage_WithNoCapableSocketDoesNotWait()
    {
        using var rig = new SocketRig();
        rig.Rig.StartSession();
        rig.Open();

        WalkShutdownTo(rig, ShutdownStage.CloseSessions);
        rig.Rig.Send(new ShutdownStageDone(ShutdownStage.CloseSessions));

        Assert.NotEqual(ShutdownStage.CloseSessions, rig.State.Shutdown.Stage);
        Assert.DoesNotContain(rig.Rig.EffectsOf<SendFrame>(), send => send.CompletionKey is not null);
    }

    [Fact]
    public void SessionsChanged_SendsSessionListToEachPageSocketThatHoldsACapabilityInOpenOrder()
    {
        using var rig = new SocketRig();
        var a = rig.Rig.StartSession();
        var b = rig.Rig.StartSession();
        var first = rig.OpenPage(a);
        var second = rig.OpenExtension(b);
        var bare = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);
        var cli = rig.Open(SocketKind.Cli, null);
        rig.Connect(cli, a);
        rig.Rig.Clear();

        rig.Rig.Send(new SessionsChanged(b.SessionId));

        var sends = rig.Rig.EffectsOf<SendFrame>().Select(send => send.SocketId).ToList();
        Assert.Equal([first, second], sends);
        var frame = rig.Sent(first).Last();
        Assert.Equal("session-list", frame.GetProperty("type").GetString());
        Assert.Equal(b.SessionId, frame.GetProperty("sessionId").GetString());
        Assert.Equal([a.SessionId, b.SessionId], frame.GetProperty("sessions").EnumerateArray().Select(item => item.GetProperty("sessionId").GetString()));
        Assert.DoesNotContain(bare, sends);
        Assert.DoesNotContain(cli, sends);
    }

    [Fact]
    public void AgentGone_InsertsAStatusEventAndStartsTheHundredMillisecondTimer()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();

        rig.Rig.Send(new AgentGone(session.SessionId));

        var insert = Assert.Single(rig.Rig.EffectsOf<InsertStatusEvent>());
        Assert.Equal((session.SessionId, "agent-gone"), (insert.SessionId, insert.State));
        var timer = Assert.Single(rig.Rig.EffectsOf<StartTimer>(), start => start.Key == SocketLimits.AgentGoneKey(session.SessionId, 0));
        Assert.Equal(TimeSpan.FromMilliseconds(100), timer.Due);
        Assert.Single(rig.Store.PeekStatusEvents(session.SessionId));
    }

    [Fact]
    public void AgentGone_WhenTheTimerFires_BroadcastsAProgressFrameToPagesWithTheCapability()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var bare = rig.Open(origin: rig.Rig.LocalOrigin, localPage: true);
        rig.Rig.Send(new AgentGone(session.SessionId));
        var before = rig.Sent(page).Count;

        rig.Rig.Send(new TimerFired(SocketLimits.AgentGoneKey(session.SessionId, 0)));

        var frame = Assert.Single(rig.Sent(page).Skip(before));
        Assert.Equal("progress", frame.GetProperty("type").GetString());
        Assert.Equal("agent-gone", frame.GetProperty("state").GetString());
        Assert.Equal(session.SessionId, frame.GetProperty("sessionId").GetString());
        Assert.Equal(0, rig.CountOf(bare, "progress"));
    }

    [Fact]
    public void AgentGone_TwoEventsForOneSession_GiveTwoProgressFrames()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var first = SocketLimits.AgentGoneKey(session.SessionId, 0);
        var second = SocketLimits.AgentGoneKey(session.SessionId, 1);

        rig.Rig.Send(new AgentGone(session.SessionId));
        rig.Rig.Send(new AgentGone(session.SessionId));
        rig.Rig.Send(new TimerFired(first));
        rig.Rig.Send(new TimerFired(second));

        Assert.Equal(2, rig.CountOf(page, "progress"));
        Assert.Equal(2, rig.Rig.EffectsOf<InsertStatusEvent>().Count());
    }

    [Fact]
    public void AgentGone_AfterTheTimerFired_ArmsAFreshTimerKeyAndSendsOneMoreProgressFrame()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var used = SocketLimits.AgentGoneKey(session.SessionId, 0);
        rig.Rig.Send(new AgentGone(session.SessionId));
        rig.Rig.Send(new TimerFired(used));
        rig.Rig.Clear();

        rig.Rig.Send(new AgentGone(session.SessionId));
        var rearm = Assert.Single(rig.Rig.EffectsOf<StartTimer>());
        rig.Rig.Send(new TimerFired(rearm.Key));

        Assert.NotEqual(used, rearm.Key);
        Assert.Equal(1, rig.CountOf(page, "progress"));
    }

    [Fact]
    public void AgentGone_WhenTheTimerFiresWithNothingPending_SendsNoProgressFrame()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var key = SocketLimits.AgentGoneKey(session.SessionId, 0);
        rig.Rig.Send(new AgentGone(session.SessionId));
        rig.Rig.Send(new TimerFired(key));
        var before = rig.CountOf(page, "progress");

        rig.Rig.Send(new TimerFired(key));

        Assert.Equal(before, rig.CountOf(page, "progress"));
    }

    private sealed class FiredCollector : IMessagePoster
    {
        public List<IDaemonMessage> Fired { get; } = [];

        public void Post(IDaemonMessage message) => Fired.Add(message);
    }

    [Fact]
    public void AgentGone_TwoEventsNinetyMillisecondsApart_GiveProgressFramesAtOneHundredAndOneHundredNinetyMilliseconds()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        var clock = new ManualTimeProvider(TestStates.Epoch);
        using var timers = new TimerInterpreter(clock);
        var collector = new FiredCollector();
        var armed = 0;

        void ArmNew()
        {
            var starts = rig.Rig.EffectsOf<StartTimer>().ToList();
            for (; armed < starts.Count; armed++)
                timers.Run(starts[armed], collector);
        }

        int ProgressAfter(int milliseconds)
        {
            clock.Advance(TimeSpan.FromMilliseconds(milliseconds));
            foreach (var fired in collector.Fired.ToList())
                rig.Rig.Send(fired);
            collector.Fired.Clear();
            return rig.CountOf(page, "progress");
        }

        rig.Rig.Send(new AgentGone(session.SessionId));
        ArmNew();
        var at89 = ProgressAfter(89);
        clock.Advance(TimeSpan.FromMilliseconds(1));
        rig.Rig.Send(new AgentGone(session.SessionId));
        ArmNew();
        var at99 = ProgressAfter(9);
        var at100 = ProgressAfter(1);
        var at189 = ProgressAfter(89);
        var at190 = ProgressAfter(1);

        Assert.Equal([0, 0, 1, 1, 2], [at89, at99, at100, at189, at190]);
    }

    [Fact]
    public void AgentGone_FiringAKeyThatAlreadyFired_SendsNothingMore()
    {
        using var rig = new SocketRig(realStore: true);
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);
        rig.Rig.Send(new AgentGone(session.SessionId));
        rig.Rig.Send(new AgentGone(session.SessionId));
        var second = SocketLimits.AgentGoneKey(session.SessionId, 1);
        rig.Rig.Send(new TimerFired(second));
        var before = rig.Sent(page).Count;

        rig.Rig.Send(new TimerFired(second));

        Assert.Equal(before, rig.Sent(page).Count);
        Assert.Equal(1, rig.CountOf(page, "progress"));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Shutdown_AfterACanvasOrCliClose_HoldsCloseSessionsUntilTheSessionClosedSendCompletesWithNoActiveSession(bool cli)
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var closer = cli ? rig.Open(SocketKind.Cli, null) : rig.OpenPage(session);
        if (cli)
            rig.Connect(closer, session);

        rig.Frame(closer, SocketRig.Chat("session-close", session));
        var keys = rig.Rig.EffectsOf<SendFrame>().Where(send => send.CompletionKey is not null).Select(send => send.CompletionKey!.Value).ToList();
        WalkShutdownTo(rig, ShutdownStage.CloseSessions);
        rig.Rig.Send(new ShutdownStageDone(ShutdownStage.CloseSessions));

        Assert.Equal(0, rig.State.Sessions.ActiveCount);
        Assert.NotEmpty(keys);
        Assert.Equal(ShutdownStage.CloseSessions, rig.State.Shutdown.Stage);
        foreach (var key in keys.Take(keys.Count - 1))
            rig.Rig.Send(new SendCompleted(key));
        Assert.Equal(ShutdownStage.CloseSessions, rig.State.Shutdown.Stage);
        rig.Rig.Send(new SendCompleted(keys[^1]));
        Assert.NotEqual(ShutdownStage.CloseSessions, rig.State.Shutdown.Stage);
    }

    [Fact]
    public void SessionsChanged_WithNoSocketOpen_EmitsNoEffect()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        rig.Rig.Clear();

        rig.Rig.Send(new SessionsChanged(session.SessionId));

        Assert.Empty(rig.Rig.EffectsOf<SendFrame>());
    }

    [Fact]
    public void SendCompleted_ForAKeyNobodyAwaits_LeavesTheShutdownStageWaiting()
    {
        using var peers = Setup();
        WalkShutdownTo(peers.Rig, ShutdownStage.CloseSessions);

        peers.Rig.Rig.Send(new SendCompleted(long.MaxValue));

        Assert.Equal(ShutdownStage.CloseSessions, peers.Rig.State.Shutdown.Stage);
        Assert.NotEmpty(peers.Rig.State.Sockets.Awaited);
    }

    [Fact]
    public void SessionClosed_AfterThePinIsCleared_StillReachesAPageWithTheCapabilityButNoExtensionOnlyFrame()
    {
        using var peers = Setup();
        peers.Rig.Rig.PinnedOrigin = null;

        peers.Rig.Rig.Send(new SessionClosed(peers.Session.SessionId, CloseReason.Canvas));

        Assert.Equal(1, Closed(peers.Rig, peers.Page));
        Assert.Equal(0, Closed(peers.Rig, peers.BareExtension));
    }

    [Fact]
    public void LinkReady_AfterThePinIsCleared_SendsNoSessionAdoptToTheOpenExtensionSocket()
    {
        using var rig = new SocketRig();
        rig.Rig.StartSession();
        var extension = rig.Open();
        rig.Rig.PinnedOrigin = null;

        rig.Frame(extension, new System.Text.Json.Nodes.JsonObject { ["type"] = "link-ready" });

        Assert.Empty(rig.Sent(extension));
    }

    [Fact]
    public void SocketClosed_ForACliSocket_TellsTheQuietSeamOnlyWhenNoOtherCliSocketHoldsTheSession()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var one = rig.Open(SocketKind.Cli, null);
        var two = rig.Open(SocketKind.Cli, null);
        rig.Connect(one, session);
        rig.Connect(two, session);
        var quiet = rig.Rig.Messages.OfType<CliQuiet>().Count();

        rig.Close(one);
        Assert.Equal(quiet, rig.Rig.Messages.OfType<CliQuiet>().Count());
        rig.Close(two);

        Assert.Equal(quiet + 1, rig.Rig.Messages.OfType<CliQuiet>().Count());
    }

    [Fact]
    public void SocketClosed_ForAPageSocket_DoesNotTouchTheQuietSeam()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var page = rig.OpenPage(session);

        rig.Close(page);

        Assert.Empty(rig.Rig.Messages.OfType<CliQuiet>());
    }
}
