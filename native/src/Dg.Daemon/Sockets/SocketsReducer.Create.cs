using Dg.Core.Json;
using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;
using Dg.Daemon.Store;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

public static partial class SocketsReducer
{
    private const string CwdError = "session-create: cwd does not resolve";

    private static void Create(Work work, ConnectionRecord record, ValidatedFrame frame)
    {
        var id = record.SocketId;
        if (record.Kind != SocketKind.Cli)
        {
            work.Send(id, SocketFrames.Error(frame.SessionId, "session-create: only an agent connection may create sessions"));
            return;
        }
        if (work.State.Sessions.Get(frame.SessionId) is not { } requester)
        {
            work.Send(id, SocketFrames.Error(frame.SessionId, "session-create: requester unknown"));
            return;
        }
        var config = work.State.Sessions.Config;
        if (work.State.Sessions.ActiveCount >= config.MaxSessions)
        {
            work.Send(
                id,
                SocketFrames.Error(
                    frame.SessionId,
                    $"session-create: refused: daemon already holds the maximum of {JsNumberText.Of(config.MaxSessions)} active sessions"
                )
            );
            return;
        }
        var identity = frame.Member("agentIdentity") is { Kind: JsKind.String } named
            ? JsWhiteSpace.Trim(named.AsString())
            : requester.AgentIdentity;
        var workset = frame.Member("workset") is { Kind: JsKind.String } listed ? listed.AsString() : null;
        var createId = -(work.Sockets.NextKey + 1);
        work.Sockets = work.Sockets.WithCreate(
            new PendingCreate(createId, id, frame.SessionId, identity, workset, frame.Member("role")!.AsString(), null)
        );
        work.Effects.Add(new ResolveCwd(createId, requester.Cwd));
    }

    private static ReduceResult Resolved(DaemonState state, CwdResolved resolved, MessageFacts facts)
    {
        if (state.Sockets.FindCreate(resolved.RequestId) is not { } create)
            return Unchanged(state);
        if (resolved.Resolved is not { } cwd)
            return CreateFailed(state, create);
        var (sessions, record) = SessionsReducer.Mint(state.Sessions, cwd, create.AgentIdentity, create.Workset, create.Role, facts);
        return new ReduceResult(
            state with { Sessions = sessions, Sockets = state.Sockets.ReplaceCreate(create with { SessionId = record.SessionId }) },
            [new SaveSession(SessionsReducer.ToPersisted(record))]
        );
    }

    private static ReduceResult Saved(DaemonState state, SaveSession save) =>
        state.Sockets.FindCreateOf(save.Session.SessionId) is null
            ? Unchanged(state)
            : new ReduceResult(
                state,
                [new Raise(new SessionsChanged(save.Session.SessionId)), new Raise(new SessionCreated(save.Session.SessionId, 0))]
            );

    private static ReduceResult CreateFailed(DaemonState state, PendingCreate create)
    {
        var sockets = state.Sockets.WithoutCreate(create.CreateId);
        return new ReduceResult(
            state with { Sockets = sockets },
            state.Sockets.Get(create.SocketId) is null
                ? []
                : [new SendFrame(create.SocketId, SocketFrames.Error(create.RequesterSessionId, CwdError))]
        );
    }

    private static ReduceResult Created(DaemonState state, SessionCreated created, MessageFacts facts)
    {
        if (state.Sessions.Get(created.SessionId) is not { } record)
            return Unchanged(state);
        var identity = state.Identity;
        var adopts = Fanout.ForEachExtension(
            state.Sockets,
            facts.PinnedOrigin,
            SocketFrames.SessionAdopt(record, identity.Port, identity.DaemonId)
        );
        if (created.RequestId > 0)
            return adopts.Count == 0 || !created.WaitForExtension
                ? new ReduceResult(state, [.. adopts, new Respond(created.RequestId, HttpBodies.Started(record, identity.Port, adopts.Count > 0))])
                : new ReduceResult(
                    state with { Sockets = state.Sockets.WithLink(new PendingLink(created.RequestId, record.SessionId)) },
                    [
                        .. adopts,
                        new StartTimer(
                            SocketLimits.StartLinkKey(created.RequestId),
                            TimeSpan.FromMilliseconds(state.Sessions.Config.ExtensionLinkWaitMs)
                        ),
                    ]
                );
        if (state.Sockets.FindCreateOf(created.SessionId) is not { } create)
            return Unchanged(state);
        var sockets = state.Sockets.WithoutCreate(create.CreateId);
        List<IDaemonEffect> effects = [];
        if (sockets.Get(create.SocketId) is { } requester)
        {
            sockets = sockets.Put(requester.WithCapability(record.SessionId, record.Token));
            effects.Add(new Raise(new ActivityNoted()));
            effects.AddRange(adopts);
            effects.Add(new SendFrame(create.SocketId, SocketFrames.SessionPending(create.RequesterSessionId, record)));
        }
        else
            effects.AddRange(adopts);
        return new ReduceResult(state with { Sockets = sockets }, effects);
    }

    private static bool IsLinkTimer(string key) => key.StartsWith(SocketLimits.StartLinkPrefix, StringComparison.Ordinal);

    private static ReduceResult LinkTimedOut(DaemonState state, string key)
    {
        if (!SocketLimits.TryParseKey(key, SocketLimits.StartLinkPrefix, out var requestId))
            return Unchanged(state);
        var (sockets, taken) = state.Sockets.TakeLinks(link => link.RequestId == requestId);
        return new ReduceResult(state with { Sockets = sockets }, AnswerLinks(state, taken, linked: false));
    }

    private static List<IDaemonEffect> AnswerLinks(DaemonState state, IReadOnlyList<PendingLink> links, bool linked)
    {
        List<IDaemonEffect> effects = [];
        foreach (var link in links)
        {
            if (state.Sessions.Get(link.SessionId) is not { State: SessionState.Active } record)
            {
                effects.Add(new CancelTimer(SocketLimits.StartLinkKey(link.RequestId)));
                effects.Add(new Respond(link.RequestId, DaemonResponse.Text(409, "session closed while waiting for the extension")));
                continue;
            }
            if (linked)
                effects.Add(new CancelTimer(SocketLimits.StartLinkKey(link.RequestId)));
            effects.Add(new Respond(link.RequestId, HttpBodies.Started(record, state.Identity.Port, linked)));
        }
        return effects;
    }
}
