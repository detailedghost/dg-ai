using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Sockets;

public static partial class SocketsReducer
{
    public static bool Handles(IDaemonMessage message) =>
        message
            is SocketOpened
                or SocketFrameReceived
                or SocketClosed
                or HandshakeReceived
                or SessionClosed
                or SessionsChanged
                or AgentGone
                or SessionCreated
                or SendCompleted
                or TouchSettled
                or MessageInserted
                or MessagesPeeked
                or StatusEventInserted
                or CwdResolved
                or StoreAcked { Effect: SaveSession }
                or EffectFailed { Effect: PinOrigin or InsertMessage or PeekTailForHistory or ResolveCwd or SaveSession or InsertStatusEvent }
        || message is TimerFired timer && timer.Key.StartsWith(SocketLimits.AgentGonePrefix, StringComparison.Ordinal);

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            SocketOpened opened => Open(state, opened),
            SocketFrameReceived received => Frame(state, received, facts),
            SocketClosed closed => Close(state, closed),
            HandshakeReceived handshake => Handshake(state, handshake),
            SessionClosed closed => Announce(state, closed, facts),
            SessionsChanged changed => ListChanged(state, changed),
            AgentGone gone => Gone(state, gone, facts),
            TimerFired timer => GoneFired(state, timer.Key),
            SessionCreated created => Created(state, created, facts),
            SendCompleted completed => Completed(state, completed),
            TouchSettled => new ReduceResult(state with { Sockets = state.Sockets with { Touch = null } }, []),
            MessageInserted inserted => Inserted(state, inserted),
            MessagesPeeked peeked => Peeked(state, peeked),
            CwdResolved resolved => Resolved(state, resolved, facts),
            StoreAcked { Effect: SaveSession save } => Saved(state, save),
            EffectFailed failed => Failed(state, failed),
            StatusEventInserted => Unchanged(state),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Open(DaemonState state, SocketOpened opened)
    {
        var record = new ConnectionRecord
        {
            SocketId = opened.SocketId,
            Kind = opened.Kind,
            Origin = opened.Origin,
            LocalPage = opened.LocalPage,
        };
        return new ReduceResult(
            state with { Sockets = state.Sockets.Put(record) },
            [new Raise(new ActivityNoted())]
        );
    }

    private static ReduceResult Close(DaemonState state, SocketClosed closed)
    {
        if (state.Sockets.Get(closed.SocketId) is not { } record)
            return Unchanged(state);
        var sockets = state.Sockets.WithoutPendingOf(closed.SocketId).Remove(closed.SocketId);
        List<IDaemonEffect> effects = [new Raise(new ActivityNoted())];
        if (record.Kind == SocketKind.Cli)
        {
            foreach (var capability in record.Capabilities)
            {
                if (!HeldByAnotherCli(sockets, capability.SessionId))
                    effects.Add(new Raise(new CliQuiet(capability.SessionId)));
            }
        }
        return new ReduceResult(state with { Sockets = sockets }, effects);
    }

    private static bool HeldByAnotherCli(SocketsState sockets, string sessionId)
    {
        foreach (var connection in sockets.Connections)
        {
            if (connection.Kind == SocketKind.Cli && connection.HasCapability(sessionId))
                return true;
        }
        return false;
    }

    private static ReduceResult ListChanged(DaemonState state, SessionsChanged changed) =>
        state.Sockets.OpenCount == 0
            ? Unchanged(state)
            : new ReduceResult(
                state,
                Fanout.BroadcastToPages(state.Sockets, changed.SessionId, SocketFrames.SessionList(changed.SessionId, state.Sessions))
            );

    private static ReduceResult Gone(DaemonState state, AgentGone gone, MessageFacts facts)
    {
        var seq = state.Sockets.NextKey;
        return new ReduceResult(
            state with { Sockets = state.Sockets.WithGone(gone.SessionId, seq) with { NextKey = seq + 1 } },
            [
                new InsertStatusEvent(gone.SessionId, "agent-gone", facts.Now),
                new StartTimer(SocketLimits.AgentGoneKey(gone.SessionId, seq), TimeSpan.FromMilliseconds(SocketLimits.AgentGoneDelayMs)),
            ]
        );
    }

    private static ReduceResult GoneFired(DaemonState state, string key)
    {
        if (!SocketLimits.TryParseAgentGoneKey(key, out var seq))
            return Unchanged(state);
        var (sockets, sessionId) = state.Sockets.TakeGone(seq);
        return sessionId is null
            ? Unchanged(state)
            : new ReduceResult(
                state with { Sockets = sockets },
                Fanout.BroadcastToPages(sockets, sessionId, SocketFrames.Progress(sessionId, "agent-gone"))
            );
    }

    private static ReduceResult Announce(DaemonState state, SessionClosed closed, MessageFacts facts)
    {
        var payload = SocketFrames.SessionClosed(closed.SessionId);
        var keepsExtensionState = closed.Reason == CloseReason.DaemonShutdown;
        var sockets = state.Sockets;
        var notified = new HashSet<long>();
        var awaited = new List<long>(sockets.Awaited);
        var effects = new List<IDaemonEffect>();
        var next = sockets.NextKey;
        foreach (var connection in sockets.Connections)
        {
            if (!connection.HasCapability(closed.SessionId))
                continue;
            if (!(keepsExtensionState && Fanout.IsExtensionPeer(connection, facts.PinnedOrigin)))
                Notify(connection.SocketId);
            sockets = sockets.Put(connection.WithoutCapability(closed.SessionId));
        }
        if (!keepsExtensionState)
        {
            foreach (var connection in sockets.Connections)
            {
                if (Fanout.IsExtensionPeer(connection, facts.PinnedOrigin) && !notified.Contains(connection.SocketId))
                    Notify(connection.SocketId);
            }
        }
        return new ReduceResult(state with { Sockets = sockets with { Awaited = awaited, NextKey = next } }, effects);

        void Notify(long socketId)
        {
            notified.Add(socketId);
            var key = next++;
            awaited.Add(key);
            effects.Add(new SendFrame(socketId, payload) { CompletionKey = key });
        }
    }

    private static ReduceResult Completed(DaemonState state, SendCompleted completed)
    {
        if (!Contains(state.Sockets.Awaited, completed.Key))
            return Unchanged(state);
        var sockets = state.Sockets.WithoutAwaited(completed.Key);
        return new ReduceResult(
            state with { Sockets = sockets },
            sockets.Awaited.Count == 0 && state.Shutdown.Stage == ShutdownStage.CloseSessions
                ? [new Raise(new ShutdownStageDone(ShutdownStage.CloseSessions))]
                : []
        );
    }

    private static bool Contains(IReadOnlyList<long> keys, long key)
    {
        foreach (var held in keys)
        {
            if (held == key)
                return true;
        }
        return false;
    }
}
