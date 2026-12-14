using System.Collections.Immutable;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Overwatch;

public static class OverwatchReducer
{
    public const string OpenTimerPrefix = "overwatch-open:";
    public const int OpenTimeoutMs = 4_000;
    public const string BoardSender = "overwatch-board";
    public const string NotifySender = "dg-daemon";
    public const string NotExtension = "overwatch-open-result is accepted only on the extension socket";

    public static bool Handles(IDaemonMessage message) =>
        message
            is OverwatchRequested
                or OverwatchOpenAnswered
                or OverwatchBoardRead
                or OverwatchLaneRemoved
                or StoreAcked { Effect: UpsertOverwatchLane or AddOverwatchMerge or SetOverwatchLaunch }
                or AgentMessageInserted
                or EffectFailed { Effect: IOverwatchStoreEffect or InsertAgentMessage }
        || message is TimerFired timer && timer.Key.StartsWith(OpenTimerPrefix, StringComparison.Ordinal);

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            OverwatchRequested requested => Requested(state, requested, facts),
            OverwatchOpenAnswered answered => Answered(state, answered),
            OverwatchBoardRead read => BoardRead(state, read.Board),
            OverwatchLaneRemoved removed => Removed(state, removed.Removed),
            StoreAcked => Written(state),
            AgentMessageInserted => Notified(state),
            TimerFired timer => OpenTimedOut(state, timer.Key[OpenTimerPrefix.Length..]),
            EffectFailed failed => Failed(state, failed.Effect),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    internal static ReduceResult Read(DaemonState state, AOverwatchStep step, DateTimeOffset now) =>
        new(With(state, step), [new ReadOverwatchBoard(now)]);

    private static DaemonState With(DaemonState state, AOverwatchStep? step) => state with { Overwatch = state.Overwatch with { Step = step } };

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Requested(DaemonState state, OverwatchRequested requested, MessageFacts facts)
    {
        var id = SessionIds.UuidFrom((facts.Random ?? throw new InvalidOperationException("the message carries no random block")).IdBytes.Span);
        var extensions = Extensions(state, facts.PinnedOrigin);
        switch (requested.Frame)
        {
            case CliOverwatchSetFrame:
                if (state.Sessions.Get(requested.SessionId) is not { State: SessionState.Active, AgentIdentity: { Length: > 0 } publisher })
                    return Error(state, requested.SocketId, requested.SessionId, "overwatch publisher session is not active");
                return Read(state, new MutationCheck(requested.SocketId, requested.SessionId, requested.Frame, publisher, facts.Now, id, extensions), facts.Now);
            case CliOverwatchRemoveFrame or CliOverwatchMergedFrame or CliOverwatchLaunchFrame:
                return Read(
                    state,
                    new MutationCheck(requested.SocketId, requested.SessionId, requested.Frame, requested.SessionId, facts.Now, id, extensions),
                    facts.Now
                );
            case CliOverwatchSnapshotFrame:
                return Read(state, new SnapshotRead(requested.SocketId), facts.Now);
            case CliOverwatchOpenFrame:
                return Open(state, requested, id, extensions);
            default:
                return Unchanged(state);
        }
    }

    private static ImmutableList<long> Extensions(DaemonState state, string? pinnedOrigin)
    {
        var builder = ImmutableList.CreateBuilder<long>();
        foreach (var connection in state.Sockets.Connections)
        {
            if (Fanout.IsExtensionPeer(connection, pinnedOrigin))
                builder.Add(connection.SocketId);
        }
        return builder.ToImmutable();
    }

    private static ReduceResult Error(DaemonState state, long socketId, string sessionId, string text) =>
        new(With(state, null), [new SendFrame(socketId, SocketFrames.Error(sessionId, text))]);

    private static ReduceResult Open(DaemonState state, OverwatchRequested requested, string requestId, ImmutableList<long> targets)
    {
        if (targets.IsEmpty)
            return Error(state, requested.SocketId, requested.SessionId, "extension not connected");
        var payload = OverwatchFrames.Open(requestId);
        List<IDaemonEffect> effects = [];
        foreach (var target in targets)
            effects.Add(new SendFrame(target, payload));
        effects.Add(new StartTimer(OpenTimerPrefix + requestId, TimeSpan.FromMilliseconds(OpenTimeoutMs)));
        var open = new OpenRequest(requestId, requested.SocketId, requested.SessionId, targets);
        return new ReduceResult(state with { Overwatch = state.Overwatch with { Opens = state.Overwatch.Opens.SetItem(requestId, open) } }, effects);
    }

    private static ReduceResult Answered(DaemonState state, OverwatchOpenAnswered answered)
    {
        if (!state.Overwatch.Opens.TryGetValue(answered.RequestId, out var open) || !open.Remaining.Contains(answered.SocketId))
            return Unchanged(state);
        var remaining = open.Remaining.Remove(answered.SocketId);
        if (!answered.Ok && !remaining.IsEmpty)
            return new ReduceResult(state with { Overwatch = state.Overwatch with { Opens = state.Overwatch.Opens.SetItem(open.RequestId, open with { Remaining = remaining }) } }, []);
        var settled = state with { Overwatch = state.Overwatch with { Opens = state.Overwatch.Opens.Remove(open.RequestId) } };
        var reply = answered.Ok ? OverwatchFrames.OpenResult() : SocketFrames.Error(open.SessionId, answered.Error ?? "extension failed to open");
        return new ReduceResult(settled, [new CancelTimer(OpenTimerPrefix + open.RequestId), new SendFrame(open.CliSocketId, reply)]);
    }

    private static ReduceResult OpenTimedOut(DaemonState state, string requestId)
    {
        if (!state.Overwatch.Opens.TryGetValue(requestId, out var open))
            return Unchanged(state);
        return new ReduceResult(
            state with { Overwatch = state.Overwatch with { Opens = state.Overwatch.Opens.Remove(requestId) } },
            [new SendFrame(open.CliSocketId, SocketFrames.Error(open.SessionId, "extension did not complete the open request"))]
        );
    }

    private static ReduceResult BoardRead(DaemonState state, OverwatchBoard board) =>
        state.Overwatch.Step switch
        {
            MutationCheck check => Check(state, check, board),
            MutationFresh fresh => Fresh(state, fresh, board),
            SnapshotRead snapshot => new ReduceResult(With(state, null), [new SendFrame(snapshot.SocketId, OverwatchFrames.SnapshotResult(board))]),
            HttpBoard http => new ReduceResult(With(state, null), [new Respond(http.RequestId, OverwatchRoutes.BoardAnswer(board))]),
            HttpAction action => OverwatchRoutes.Act(With(state, null), action, board),
            _ => Unchanged(state),
        };

    private static ReduceResult Check(DaemonState state, MutationCheck check, OverwatchBoard board)
    {
        if (
            check.Frame is CliOverwatchSetFrame set
            && OverwatchBoards.Find(board, set.Update.Chat) is null
            && board.Lanes.Count >= ChatFormat.OverwatchMaxLanes
        )
            return Error(state, check.SocketId, check.SessionId, $"overwatch board already has {ChatFormat.OverwatchMaxLanes} lanes");
        var now = DaemonDb.Iso(check.Now);
        var prospective = OverwatchBoards.Prospective(board, check.Frame, check.Publisher, now);
        if (!prospective.IsOk)
            return Error(state, check.SocketId, check.SessionId, prospective.Error!);
        if (OverwatchBoards.ValidationError(prospective.Value) is { } invalid)
            return Error(state, check.SocketId, check.SessionId, invalid);
        var (operation, write) = check.Frame switch
        {
            CliOverwatchSetFrame => ("set", (IStoreEffect)new UpsertOverwatchLane(prospective.Value.Lanes[0])),
            CliOverwatchRemoveFrame remove => ("remove", new RemoveOverwatchLane(remove.Chat)),
            CliOverwatchMergedFrame merged => ("merged", new AddOverwatchMerge(merged.Mr, merged.Title, check.Now)),
            CliOverwatchLaunchFrame launch => ("launch", (IStoreEffect)new SetOverwatchLaunch(launch.GoLive, launch.GoNoGo)),
            _ => throw new InvalidOperationException($"{check.Frame.GetType().Name} is not a board mutation"),
        };
        return new ReduceResult(With(state, new MutationWrite(check.SocketId, check.SessionId, operation, check.Now, check.NotifyId, check.Extensions)), [write]);
    }

    private static ReduceResult Written(DaemonState state) =>
        state.Overwatch.Step is MutationWrite write ? Refresh(state, write, broadcast: true) : Unchanged(state);

    private static ReduceResult Removed(DaemonState state, bool removed) =>
        state.Overwatch.Step is MutationWrite write ? Refresh(state, write, removed) : Unchanged(state);

    private static ReduceResult Refresh(DaemonState state, MutationWrite write, bool broadcast) =>
        Read(state, new MutationFresh(write.SocketId, write.SessionId, write.Operation, broadcast, write.NotifyId, write.Extensions, write.Now), write.Now);

    private static ReduceResult Fresh(DaemonState state, MutationFresh fresh, OverwatchBoard board)
    {
        if (!fresh.Broadcast)
            return new ReduceResult(With(state, null), [new SendFrame(fresh.SocketId, OverwatchFrames.MutationResult(fresh.Operation, board))]);
        List<IDaemonEffect> effects = [];
        var payload = OverwatchFrames.State(board);
        foreach (var extension in fresh.Extensions)
            effects.Add(new SendFrame(extension, payload));
        effects.Add(
            new InsertAgentMessage(ChatFormat.OverwatchSessionId, NotifySender, BoardSender, fresh.NotifyId, OverwatchFrames.BoardChanged(fresh.SessionId), fresh.Now)
        );
        return new ReduceResult(With(state, new MutationNotified(fresh.SocketId, fresh.Operation, board)), effects);
    }

    private static ReduceResult Notified(DaemonState state) =>
        state.Overwatch.Step switch
        {
            MutationNotified notified => new ReduceResult(
                With(state, null),
                [new SendFrame(notified.SocketId, OverwatchFrames.MutationResult(notified.Operation, notified.Board))]
            ),
            HttpActionQueued queued => new ReduceResult(With(state, null), [new Respond(queued.RequestId, OverwatchRoutes.OkAnswer)]),
            _ => Unchanged(state),
        };

    private static ReduceResult Failed(DaemonState state, IDaemonEffect effect) =>
        (state.Overwatch.Step, effect) switch
        {
            (MutationCheck or MutationWrite or MutationFresh or SnapshotRead, IOverwatchStoreEffect) or (MutationNotified, InsertAgentMessage) => new ReduceResult(
                With(state, null),
                [new CloseSocket(SocketOf(state.Overwatch.Step), SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
            ),
            (HttpBoard http, IOverwatchStoreEffect) => new ReduceResult(With(state, null), [new Respond(http.RequestId, DaemonResponse.InternalError)]),
            (HttpAction action, IOverwatchStoreEffect) => new ReduceResult(With(state, null), [new Respond(action.RequestId, DaemonResponse.InternalError)]),
            (HttpActionQueued queued, InsertAgentMessage) => new ReduceResult(With(state, null), [new Respond(queued.RequestId, DaemonResponse.InternalError)]),
            _ => Unchanged(state),
        };

    private static long SocketOf(AOverwatchStep? step) =>
        step switch
        {
            MutationCheck check => check.SocketId,
            MutationWrite write => write.SocketId,
            MutationFresh fresh => fresh.SocketId,
            MutationNotified notified => notified.SocketId,
            SnapshotRead snapshot => snapshot.SocketId,
            _ => throw new InvalidOperationException("the step has no socket"),
        };
}
