using System.Text;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

public static partial class SocketsReducer
{
    private static bool IsCliTimer(string key) =>
        key.StartsWith(SocketLimits.RecvTimeoutPrefix, StringComparison.Ordinal)
        || key.StartsWith(SocketLimits.RecvBackstopPrefix, StringComparison.Ordinal)
        || key.StartsWith(SocketLimits.ManifestPrefix, StringComparison.Ordinal);

    private static void CliFrame(Work work, ConnectionRecord record, ACliFrame frame)
    {
        var id = record.SocketId;
        if (record.Kind != SocketKind.Cli)
        {
            work.Send(id, SocketFrames.Error(SocketLimits.TransportErrorSessionId, "cli-* frames are accepted only on /cli"));
            work.NoteInvalid(id);
            return;
        }
        if (record.Capabilities.Count == 0)
        {
            work.Send(id, SocketFrames.Error(SocketLimits.TransportErrorSessionId, "cli frame requires /cli"));
            work.NoteInvalid(id);
            return;
        }
        var sessionId = record.Capabilities[0].SessionId;
        work.BeginTouch(id, sessionId);
        switch (frame)
        {
            case CliRecvFrame recv:
                var recvId = work.Sockets.NextKey;
                work.Sockets = work.Sockets.WithRecv(new PendingRecv(recvId, id, sessionId, recv.Block, recv.TimeoutMs)) with { NextKey = recvId + 1 };
                work.Raise(new RecvClaim(recvId));
                break;
            case CliAckFrame ack:
                work.Sockets = work.Sockets with { Cursor = new AckCursor(sessionId, ack.ClaimId) };
                work.Effects.Add(new AckMessage(sessionId, ack.ClaimId, work.Facts.Now));
                break;
            case CliSendFrame send:
                CliSend(work, id, sessionId, send);
                break;
            case CliProgressFrame progress:
                work.Effects.Add(new InsertStatusEvent(sessionId, progress.State, work.Facts.Now));
                Fanout.ToPagesOf(work.Sockets, sessionId, SocketFrames.Progress(sessionId, progress.State), work.Effects);
                break;
            case CliNoticeFrame { Shown: true }:
                NoticeShown(work, id, sessionId);
                break;
            case CliNoticeFrame:
                ClaimNotice(work, id, sessionId);
                break;
            case CliPublishFrame publish:
                CliPublish(work, id, sessionId, publish);
                break;
            default:
                work.Raise(new Dg.Daemon.Overwatch.OverwatchRequested(id, sessionId, frame));
                break;
        }
    }

    private static void ClaimNotice(Work work, long id, string sessionId)
    {
        var notify = work.Sockets.NeedsNotice(sessionId);
        if (notify && work.Sockets.Get(id) is { } cli)
            work.Sockets = work.Sockets.Put(cli with { NoticeClaim = sessionId });
        work.Send(id, CliFrames.NoticeClaimResult(notify));
    }

    private static void NoticeShown(Work work, long id, string sessionId)
    {
        if (work.Sockets.Get(id) is { } cli && cli.NoticeClaim == sessionId)
            work.Sockets = work.Sockets.Put(cli with { NoticeClaim = null }) with { Noticed = [.. work.Sockets.Noticed, sessionId] };
    }

    private static void CliSend(Work work, long id, string sessionId, CliSendFrame send)
    {
        var bytes = Encoding.UTF8.GetByteCount(send.Body);
        if (bytes > ChatFormat.MaxMessageBodyBytes)
        {
            work.Send(id, SocketFrames.Error(sessionId, $"cli-send body of {bytes} bytes exceeds CHAT_MAX_MESSAGE_BODY_BYTES ({ChatFormat.MaxMessageBodyBytes})"));
            return;
        }
        if (send.To is { } to)
        {
            if (work.State.Sessions.Get(sessionId) is not { } sender)
            {
                work.Send(id, SocketFrames.Error(sessionId, "cli-send to an agent identity requires a live session"));
                return;
            }
            work.Raise(new CliSendAccepted(sessionId, send.Body, JsWhiteSpace.Trim(to), sender.AgentIdentity));
            return;
        }
        work.Sockets = work.Sockets.WithoutNoticed(sessionId);
        work.Raise(new CliSendAccepted(sessionId, send.Body, null, null));
    }

    private static ReduceResult SendAccepted(DaemonState state, CliSendAccepted accepted, MessageFacts facts)
    {
        var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var id = SessionIds.UuidFrom(random.IdBytes.Span);
        if (accepted is { Recipient: { } recipient, SenderIdentity: { } sender })
            return new ReduceResult(state, [new AfterTouch(new InsertAgentMessage(accepted.SessionId, sender, recipient, id, accepted.Body, facts.Now))]);
        List<IDaemonEffect> effects = [new InsertMessage(accepted.SessionId, id, "agent", accepted.Body, facts.Now)];
        Fanout.ToPagesOf(state.Sockets, accepted.SessionId, SocketFrames.AgentMessage(accepted.SessionId, accepted.Body), effects);
        for (var i = 0; i < effects.Count; i++)
            effects[i] = new AfterTouch(effects[i]);
        return new ReduceResult(state, effects);
    }

    private static void CliPublish(Work work, long id, string sessionId, CliPublishFrame publish)
    {
        var bytes = JsJson.ByteCount(publish.Commands);
        if (bytes > ChatFormat.MaxManifestBytes)
        {
            work.Send(id, SocketFrames.Error(sessionId, $"command manifest of {bytes} bytes exceeds CHAT_MAX_MANIFEST_BYTES ({ChatFormat.MaxManifestBytes})"));
            return;
        }
        var entries = publish.Commands.Items;
        var executables = new string?[entries.Count];
        for (var i = 0; i < entries.Count; i++)
            executables[i] = entries[i].TryGetProperty("argv", out var argv) && argv!.Items.Count > 0 ? argv.Items[0].AsString() : null;
        work.Sockets = work.Sockets with { Cursor = new PublishCursor(id, sessionId, publish.Commands, publish.Subagents) };
        work.Effects.Add(new LookupExecutables(executables));
    }

    private static ReduceResult Claim(DaemonState state, RecvClaim claim, MessageFacts facts) =>
        state.Sockets.FindRecv(claim.RecvId) is { } recv
            ? new ReduceResult(
                state with { Sockets = state.Sockets with { Cursor = new RecvCursor(recv.RecvId) } },
                [new ClaimNext(recv.SessionId, facts.Now)]
            )
            : Unchanged(state);

    private static PendingRecv? CursorRecv(DaemonState state) =>
        state.Sockets.Cursor is RecvCursor cursor ? state.Sockets.FindRecv(cursor.RecvId) : null;

    private static DaemonState WithoutCursor(DaemonState state) => state with { Sockets = state.Sockets with { Cursor = null } };

    private static ReduceResult HumanClaimed(DaemonState state, MessageClaimed claimed, MessageFacts facts)
    {
        if (CursorRecv(state) is not { } recv)
            return Unchanged(state);
        if (claimed.Message is { } message)
            return Settle(WithoutCursor(state), recv, CliFrames.Delivered(message));
        return state.Sessions.Get(recv.SessionId)?.AgentIdentity is { Length: > 0 } identity
            ? new ReduceResult(state, [new ClaimNextAgentMessage(identity, recv.SessionId, facts.Now)])
            : NothingClaimed(WithoutCursor(state), recv);
    }

    private static ReduceResult AgentClaimed(DaemonState state, AgentMessageClaimed claimed)
    {
        if (CursorRecv(state) is not { } recv)
            return Unchanged(state);
        return claimed.Message is { } message
            ? Settle(WithoutCursor(state), recv, CliFrames.Delivered(message))
            : NothingClaimed(WithoutCursor(state), recv);
    }

    private static ReduceResult NothingClaimed(DaemonState state, PendingRecv recv)
    {
        if (recv.Parked)
            return Unchanged(state);
        if (!recv.Block)
            return Settle(state, recv, CliFrames.RecvResult("empty"));
        if (state.Sessions.Get(recv.SessionId) is not { State: SessionState.Active })
            return Settle(state, recv, CliFrames.RecvResult("closed"));
        return new ReduceResult(
            state with { Sockets = state.Sockets.WithRecv(recv with { Parked = true }) },
            [
                new StartTimer(SocketLimits.RecvTimeoutKey(recv.RecvId), TimeSpan.FromMilliseconds(recv.TimeoutMs)),
                new StartTimer(SocketLimits.RecvBackstopKey(recv.RecvId), TimeSpan.FromMilliseconds(CliFrames.RecvBackstopPollMs)),
            ]
        );
    }

    private static ReduceResult Settle(DaemonState state, PendingRecv recv, byte[] result)
    {
        List<IDaemonEffect> effects = [];
        var sockets = SettleInto(state.Sockets, recv, result, effects);
        return new ReduceResult(state with { Sockets = sockets }, effects);
    }

    private static SocketsState SettleInto(SocketsState sockets, PendingRecv recv, byte[]? result, List<IDaemonEffect> effects)
    {
        effects.Add(new CancelTimer(SocketLimits.RecvTimeoutKey(recv.RecvId)));
        effects.Add(new CancelTimer(SocketLimits.RecvBackstopKey(recv.RecvId)));
        if (result is not null)
            effects.Add(new SendFrame(recv.SocketId, result));
        return sockets.WithoutRecv(recv.RecvId);
    }

    private static ReduceResult Stored(DaemonState state)
    {
        List<IDaemonEffect> effects = [];
        foreach (var recv in state.Sockets.Recvs)
        {
            if (recv.Parked)
                effects.Add(new Raise(new RecvClaim(recv.RecvId)));
        }
        return new ReduceResult(state, effects);
    }

    private static ReduceResult CliTimer(DaemonState state, string key)
    {
        if (SocketLimits.TryParseKey(key, SocketLimits.RecvTimeoutPrefix, out var timedOut))
        {
            return state.Sockets.FindRecv(timedOut) is { Parked: true } recv
                ? Settle(state, recv, CliFrames.RecvResult("timeout"))
                : Unchanged(state);
        }
        if (SocketLimits.TryParseKey(key, SocketLimits.RecvBackstopPrefix, out var polled))
        {
            return state.Sockets.FindRecv(polled) is { Parked: true } recv
                ? new ReduceResult(
                    state,
                    [
                        new StartTimer(SocketLimits.RecvBackstopKey(recv.RecvId), TimeSpan.FromMilliseconds(CliFrames.RecvBackstopPollMs)),
                        new Raise(new RecvClaim(recv.RecvId)),
                    ]
                )
                : Unchanged(state);
        }
        if (!SocketLimits.TryParseKey(key, SocketLimits.ManifestPrefix, out var seq))
            return Unchanged(state);
        var (sockets, broadcast) = state.Sockets.TakeBroadcast(seq);
        if (broadcast is null)
            return Unchanged(state);
        List<IDaemonEffect> effects = [];
        if (state.Shutdown.Stage is null)
            Fanout.ToPagesOf(sockets, broadcast.SessionId, CliFrames.ManifestPublish(broadcast), effects);
        return new ReduceResult(state with { Sockets = sockets }, effects);
    }

    private static ReduceResult AckResult(DaemonState state, MessageAckResult result, MessageFacts facts)
    {
        if (state.Sockets.Cursor is not AckCursor cursor)
            return Unchanged(state);
        var cleared = WithoutCursor(state);
        return !result.Acked && state.Sessions.Get(cursor.SessionId)?.AgentIdentity is { Length: > 0 } identity
            ? new ReduceResult(cleared, [new AckAgentMessage(identity, cursor.ClaimId, facts.Now)])
            : Unchanged(cleared);
    }

    private static ReduceResult LookedUp(DaemonState state, ExecutablesLookedUp lookedUp, MessageFacts facts)
    {
        if (state.Sockets.Cursor is not PublishCursor cursor)
            return Unchanged(state);
        var entries = cursor.Commands.Items;
        for (var i = 0; i < entries.Count && i < lookedUp.Results.Count; i++)
        {
            var entry = entries[i];
            var executable = entry.TryGetProperty("argv", out var argv) && argv!.Items.Count > 0 ? argv.Items[0].AsString() : null;
            if (ExecutableCheck.Verdict(executable, lookedUp.Results[i]) is not { } reason)
                continue;
            var label = entry.TryGetProperty("label", out var named) ? named!.AsString() : "";
            return new ReduceResult(
                WithoutCursor(state),
                [new SendFrame(cursor.SocketId, SocketFrames.Error(cursor.SessionId, $"command manifest[{i}] ({label}) {reason}"))]
            );
        }
        return new ReduceResult(state, [new SaveCommandManifest(cursor.SessionId, cursor.Commands, Names(cursor.Subagents), facts.Now)]);
    }

    private static List<string> Names(JsValue? subagents)
    {
        var names = new List<string>(subagents?.Items.Count ?? 0);
        foreach (var name in subagents?.Items ?? [])
            names.Add(name.AsString());
        return names;
    }

    private static ReduceResult ManifestSaved(DaemonState state)
    {
        if (state.Sockets.Cursor is not PublishCursor cursor)
            return Unchanged(state);
        var seq = state.Sockets.NextKey;
        var sockets = state.Sockets with
        {
            Cursor = null,
            NextKey = seq + 1,
            Broadcasts = [.. state.Sockets.Broadcasts, new ManifestBroadcast(seq, cursor.SessionId, cursor.Commands, cursor.Subagents)],
        };
        return new ReduceResult(
            state with { Sockets = sockets },
            [new StartTimer(SocketLimits.ManifestKey(seq), TimeSpan.FromMilliseconds(CliFrames.ManifestBroadcastDelayMs))]
        );
    }

    private static SocketsState DropRecvsOf(SocketsState sockets, Func<PendingRecv, bool> match, byte[]? result, List<IDaemonEffect> effects)
    {
        foreach (var recv in sockets.Recvs)
        {
            if (match(recv))
                sockets = SettleInto(sockets, recv, result, effects);
        }
        return sockets;
    }

    private static ReduceResult CliFailed(DaemonState state)
    {
        var cleared = WithoutCursor(state);
        return cleared.Sockets.Touch is { Failed: false } touch
            ? new ReduceResult(
                cleared with { Sockets = cleared.Sockets with { Touch = touch with { Failed = true } } },
                [new CloseSocket(touch.SocketId, SocketLimits.InternalErrorCloseCode, SocketLimits.InternalErrorReason)]
            )
            : Unchanged(cleared);
    }
}
