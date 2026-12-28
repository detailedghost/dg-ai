using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Runtime;
using Dg.Daemon.Serve;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Store;

namespace Dg.Daemon.Sessions;

public static class SessionsReducer
{
    public const string SweepKey = "sessions.sweep";
    public const string IdleKey = "sessions.idle";
    public const string IdleLogLine =
        "idle TTL expired with no sessions, connections, enabled jobs or running services — exiting";

    private const long MaxSweepIntervalMs = 60_000;
    private const long MaxTimerMs = int.MaxValue;

    public static bool Handles(IDaemonMessage message) =>
        message
            is Started
                or SessionsLoaded
                or CwdResolved
                or SessionTouched
                or CliAttached
                or CliQuiet
                or CliDetached
                or CloseSession
                or CloseAllSessions
                or ClearDisconnectedSessions
                or SweepTick
                or SessionClosed
                or SessionsChanged
                or ActivityNoted
                or AgentGone
                or StoreAcked
                or CountResult
                or ArchivePruned
                or TimerFired { Key: SweepKey or IdleKey }
                or CloseBegin
                or CloseCommitted
                or SweepEvict
                or EffectFailed { Effect: SaveSession or ArchiveSession or MaintainArchive or WalPageCount };

    public static ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        message switch
        {
            Started => Start(state, facts),
            SessionsLoaded loaded => Load(state, loaded, facts),
            CwdResolved resolved => Resolved(state, resolved, facts),
            SessionTouched touched => Touch(state, touched.SessionId, facts),
            CliAttached attached => Attach(state, attached.SessionId, facts),
            CliQuiet quiet => Quiet(state, quiet.SessionId, facts),
            CliDetached detached => Detach(state, detached.SessionId, facts),
            CloseSession close => CloseOne(state, close.SessionId, close.Reason, facts),
            CloseAllSessions all => CloseAll(state, all.Reason, facts),
            ClearDisconnectedSessions clear => Clear(state, clear.RequestId, facts),
            SweepTick => Sweep(state, facts),
            SessionClosed closed => Log(state, $"session {closed.SessionId} closed ({CloseReasons.Wire(closed.Reason)})"),
            SessionsChanged => NoteActivity(state, facts),
            ActivityNoted => NoteActivity(state, facts),
            AgentGone => Unchanged(state),
            StoreAcked { Effect: SaveSession save } => Saved(state, save),
            StoreAcked => Unchanged(state),
            CountResult { Effect: WalPageCount } wal => WalCounted(state, wal.Count, facts),
            CountResult { Effect: PruneMessages } pruned => RowsPruned(state, pruned.Count),
            CountResult { Effect: PruneAgentMessages } pruned => pruned.Count > 0
                ? Log(state, $"pruned {pruned.Count} agent message(s) past the {StoreLimits.AgentMessageRetentionDays}-day retention window")
                : Unchanged(state),
            CountResult => Unchanged(state),
            ArchivePruned pruned => ArchiveMaintained(state, pruned, facts),
            TimerFired { Key: SweepKey } => SweepFired(state),
            TimerFired { Key: IdleKey } => IdleFired(state, facts),
            EffectFailed { Effect: SaveSession save } => SaveFailed(state, save),
            CloseBegin begin => Begun(state, begin),
            CloseCommitted committed => Committed(state, committed),
            SweepEvict => Evicted(state, facts),
            EffectFailed { Effect: ArchiveSession } => CloseFailed(state),
            EffectFailed { Effect: MaintainArchive or WalPageCount } => MaintenanceFailed(state),
            _ => throw new InvalidOperationException($"unhandled message {message.GetType().Name}"),
        };

    private static ReduceResult Unchanged(DaemonState state) => new(state, []);

    private static ReduceResult Log(DaemonState state, string text) =>
        new(state, [new WriteLog(DaemonLogLevel.Info, text)]);

    private static TimeSpan Due(long ms) => TimeSpan.FromMilliseconds(Math.Clamp(ms, 0, MaxTimerMs));

    private static long SweepIntervalMs(SessionConfig config) => Math.Min(config.SessionTtlMs, MaxSweepIntervalMs);

    private static ReduceResult Start(DaemonState state, MessageFacts facts)
    {
        var config = state.Sessions.Config;
        List<IDaemonEffect> effects = [new StartTimer(SweepKey, Due(SweepIntervalMs(config)))];
        var sessions = state.Sessions with { LastRowPruneAt = facts.NowMs, SweepArmed = true };
        if (IdleInputs.Of(state, facts).IsIdle)
        {
            effects.Add(new StartTimer(IdleKey, Due(config.IdleTtlMs)));
            sessions = sessions with { IdleDueAt = facts.NowMs + config.IdleTtlMs };
        }
        return new ReduceResult(state with { Sessions = sessions }, effects);
    }

    private static ReduceResult Load(DaemonState state, SessionsLoaded loaded, MessageFacts facts)
    {
        var sessions = state.Sessions;
        List<IDaemonEffect> effects = [];
        foreach (var row in loaded.Sessions)
        {
            if (row.State == "active" && row.FriendlyName is not null)
                sessions = sessions.Put(FromPersisted(row, row.FriendlyName));
        }
        foreach (var row in loaded.Sessions)
        {
            if (row.State != "active" || row.FriendlyName is not null)
                continue;
            var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
            var named = FromPersisted(row, FriendlyNames.Generate(sessions.ActiveNames(), random.NameDraws));
            sessions = sessions.Put(named);
            effects.Add(new SaveSession(ToPersisted(named)));
        }
        return new ReduceResult(state with { Sessions = sessions }, effects);
    }

    private static ReduceResult Resolved(DaemonState state, CwdResolved resolved, MessageFacts facts)
    {
        if (!state.Http.Pending.TryGetValue(resolved.RequestId, out var pending) || pending.Start is not { } start)
            return Unchanged(state);
        if (resolved.Resolved is not { } cwd)
            return Refused(state, pending, start);
        var (sessions, record) = Mint(state.Sessions, cwd, start.AgentIdentity, start.Workset, start.Role, facts);
        var tracked = pending with { Start = start with { SessionId = record.SessionId } };
        return new ReduceResult(
            state with { Sessions = sessions, Http = state.Http.With(tracked) },
            [new SaveSession(ToPersisted(record))]
        );
    }

    public static (SessionsState Sessions, SessionRecord Record) Mint(
        SessionsState sessions,
        string cwd,
        string agentIdentity,
        string? workset,
        string role,
        MessageFacts facts
    )
    {
        var random = facts.Random ?? throw new InvalidOperationException("the message carries no random block");
        var record = new SessionRecord
        {
            SessionId = SessionIds.UuidFrom(random.IdBytes.Span),
            Token = SessionIds.TokenFrom(random.TokenBytes.Span),
            Cwd = cwd,
            AgentIdentity = agentIdentity,
            FriendlyName = FriendlyNames.Generate(sessions.ActiveNames(), random.NameDraws),
            Workset = workset,
            Role = role,
            CreatedAt = facts.NowMs,
            LastActivityAt = facts.NowMs,
        };
        return (sessions.Put(record), record);
    }

    private static ReduceResult Refused(DaemonState state, PendingRequest pending, PendingStart start) =>
        new(
            state with { Http = state.Http.Without(pending.RequestId) },
            [new Respond(pending.RequestId, DaemonResponse.Text(400, $"cwd does not resolve: {start.Cwd}"))]
        );

    private static ReduceResult Saved(DaemonState state, SaveSession save)
    {
        if (state.Http.FindStart(save.Session.SessionId) is not { } pending || state.Sessions.Get(save.Session.SessionId) is not { } record)
            return Unchanged(state);
        return new ReduceResult(
            state with { Http = state.Http.Without(pending.RequestId) },
            [new Raise(new SessionsChanged(record.SessionId)), new Raise(new SessionCreated(record.SessionId, pending.RequestId, pending.Start?.WaitForExtension == true))]
        );
    }

    private static ReduceResult SaveFailed(DaemonState state, SaveSession save)
    {
        if (state.Http.FindStart(save.Session.SessionId) is { Start: { } start } pending)
            return Refused(state, pending, start);
        return Unchanged(state with { Sessions = state.Sessions with { CloseAborted = true, Maintenance = null } });
    }

    private static ReduceResult Touch(DaemonState state, string sessionId, MessageFacts facts)
    {
        if (state.Sessions.Get(sessionId) is not { State: SessionState.Active } record)
            return Unchanged(state);
        var touched = record with { LastActivityAt = facts.NowMs };
        return new ReduceResult(state with { Sessions = state.Sessions.Put(touched) }, [new SaveSession(ToPersisted(touched))]);
    }

    private static ReduceResult Attach(DaemonState state, string sessionId, MessageFacts facts)
    {
        if (state.Sessions.Get(sessionId) is not { State: SessionState.Active } record)
            return Unchanged(state);
        if (record is { CliAttached: true, CliQuietSince: null, CliDetachedAt: null })
            return Unchanged(state);
        var attached = record with
        {
            CliAttached = true,
            CliQuietSince = null,
            CliDetachedAt = null,
            LastActivityAt = facts.NowMs,
        };
        return new ReduceResult(
            state with { Sessions = state.Sessions.Put(attached) },
            state.Http.HasCliUpgrade(sessionId)
                ? [new SaveSession(ToPersisted(attached))]
                : [new SaveSession(ToPersisted(attached)), new Raise(new SessionsChanged(sessionId))]
        );
    }

    private static ReduceResult Quiet(DaemonState state, string sessionId, MessageFacts facts)
    {
        if (state.Sessions.Get(sessionId) is not { State: SessionState.Active, CliAttached: true, CliQuietSince: null } record)
            return Unchanged(state);
        var quiet = record with { CliQuietSince = facts.NowMs };
        return new ReduceResult(
            state with { Sessions = state.Sessions.Put(quiet) },
            [new SaveSession(ToPersisted(quiet)), new Raise(new SessionsChanged(sessionId))]
        );
    }

    private static ReduceResult Detach(DaemonState state, string sessionId, MessageFacts facts)
    {
        if (state.Sessions.Get(sessionId) is not { State: SessionState.Active, CliAttached: true } record)
            return Unchanged(state);
        var detached = record with { CliAttached = false, CliDetachedAt = facts.NowMs };
        return new ReduceResult(
            state with { Sessions = state.Sessions.Put(detached) },
            [
                new SaveSession(ToPersisted(detached)),
                new Raise(new AgentGone(sessionId)),
                new Raise(new SessionsChanged(sessionId)),
            ]
        );
    }

    private static ReduceResult CloseOne(DaemonState state, string sessionId, CloseReason reason, MessageFacts facts)
    {
        var effects = new List<IDaemonEffect>();
        if (reason == CloseReason.DaemonShutdown)
            return new ReduceResult(state with { Sessions = CloseForShutdown(state.Sessions, sessionId, facts, effects) }, effects);
        return Begin(state, [sessionId], reason, CloseFollow.None, facts);
    }

    private static ReduceResult CloseAll(DaemonState state, CloseReason reason, MessageFacts facts)
    {
        var follow = state.Shutdown.Stage == ShutdownStage.CloseSessions ? CloseFollow.StageDone : CloseFollow.None;
        if (reason != CloseReason.DaemonShutdown)
            return Begin(state, [.. state.Sessions.Records.Select(record => record.SessionId)], reason, follow, facts);
        var effects = new List<IDaemonEffect>();
        var sessions = state.Sessions;
        foreach (var record in state.Sessions.Records)
            sessions = CloseForShutdown(sessions, record.SessionId, facts, effects);
        if (follow == CloseFollow.StageDone)
            effects.Add(new Raise(new ShutdownStageDone(ShutdownStage.CloseSessions)));
        return new ReduceResult(state with { Sessions = sessions }, effects);
    }

    private static SessionsState CloseForShutdown(SessionsState sessions, string sessionId, MessageFacts facts, List<IDaemonEffect> effects)
    {
        if (sessions.Get(sessionId) is not { State: SessionState.Active } record)
            return sessions;
        var closed = record with { State = SessionState.Closed, ClosedAt = facts.NowMs };
        effects.Add(new SaveSession(ToPersisted(closed) with { State = "active", CliAttached = false }));
        effects.Add(new Raise(new SessionClosed(sessionId, CloseReason.DaemonShutdown)));
        effects.Add(new Raise(new SessionsChanged(sessionId)));
        return sessions.Put(closed);
    }

    private static ReduceResult Begin(
        DaemonState state,
        IReadOnlyList<string> ids,
        CloseReason reason,
        CloseFollow follow,
        MessageFacts facts,
        SessionsState? basis = null,
        List<IDaemonEffect>? effects = null
    )
    {
        effects ??= [];
        var sessions = (basis ?? state.Sessions) with { CloseAborted = false };
        foreach (var id in ids)
        {
            if (sessions.Get(id) is not { State: SessionState.Active } record)
                continue;
            var closed = record with { State = SessionState.Closed, ClosedAt = facts.NowMs };
            effects.Add(WhenOpen.Step(new CloseBegin(id, facts.NowMs)));
            effects.Add(WhenOpen.Run(new ArchiveSession(ToPersisted(closed), CloseReasons.Wire(reason), facts.Now)));
            effects.Add(WhenOpen.Step(new CloseCommitted(id, reason)));
        }
        switch (follow)
        {
            case CloseFollow.StageDone:
                effects.Add(WhenOpen.Step(new ShutdownStageDone(ShutdownStage.CloseSessions)));
                break;
            case CloseFollow.Clear:
                effects.Add(WhenOpen.Run(new WalPageCount()));
                break;
            case CloseFollow.Sweep:
                effects.Add(WhenOpen.Step(new SweepEvict()));
                effects.Add(WhenOpen.Run(new WalPageCount()));
                break;
        }
        return new ReduceResult(state with { Sessions = sessions }, effects);
    }

    private static ReduceResult Begun(DaemonState state, CloseBegin begin)
    {
        if (state.Sessions.CloseAborted || state.Sessions.Get(begin.SessionId) is not { State: SessionState.Active } record)
            return Unchanged(state);
        return new ReduceResult(
            state with { Sessions = state.Sessions.Put(record with { State = SessionState.Closed, ClosedAt = begin.ClosedAt }) },
            []
        );
    }

    private static ReduceResult Committed(DaemonState state, CloseCommitted committed) =>
        state.Sessions.CloseAborted
            ? Unchanged(state)
            : new ReduceResult(
                state,
                [
                    new RemoveSessionToken(committed.SessionId),
                    new Raise(new SessionClosed(committed.SessionId, committed.Reason)),
                    new Raise(new SessionsChanged(committed.SessionId)),
                ]
            );

    private static ReduceResult Evicted(DaemonState state, MessageFacts facts)
    {
        var retention = state.Sessions.Config.ClosedRetentionMs;
        return new ReduceResult(
            state with
            {
                Sessions = state.Sessions.Evict(record =>
                    record is { State: SessionState.Closed, ClosedAt: { } closedAt } && facts.NowMs - closedAt >= retention
                ),
            },
            []
        );
    }

    private static ReduceResult Clear(DaemonState state, long requestId, MessageFacts facts)
    {
        var closed = new List<string>();
        foreach (var record in state.Sessions.Records)
        {
            if (Liveness.IsManuallyClearable(record.State, record.CliAttached))
                closed.Add(record.SessionId);
        }
        return Begin(
            state,
            closed,
            CloseReason.Expired,
            CloseFollow.Clear,
            facts,
            state.Sessions with { Maintenance = new MaintenanceRun(requestId, closed) }
        );
    }

    private static ReduceResult Sweep(DaemonState state, MessageFacts facts)
    {
        var now = facts.NowMs;
        var config = state.Sessions.Config;
        var effects = new List<IDaemonEffect>();
        var sessions = state.Sessions;
        foreach (var record in state.Sessions.Records)
        {
            if (!Liveness.ShouldReleaseClaim(new ClaimSnapshot(record.CliAttached, record.CliQuietSince, HasLiveCliSocket(state.Sockets, record.SessionId)), now, config.CliReattachGraceMs))
                continue;
            var detached = record with { CliAttached = false, CliDetachedAt = now };
            sessions = sessions.Put(detached);
            effects.Add(WhenOpen.Run(new SaveSession(ToPersisted(detached))));
            effects.Add(WhenOpen.Run(new Raise(new AgentGone(record.SessionId))));
            effects.Add(WhenOpen.Run(new Raise(new SessionsChanged(record.SessionId))));
        }
        var limits = new ReapLimits(config.SessionTtlMs, config.AgentGoneMs);
        var expired = new List<string>();
        foreach (var record in sessions.Records)
        {
            var snapshot = new ReapSnapshot(record.State, record.CreatedAt, record.LastActivityAt, record.CliAttached, record.CliDetachedAt, HasLiveCliSocket(state.Sockets, record.SessionId));
            if (Liveness.ShouldReapSession(snapshot, now, limits))
                expired.Add(record.SessionId);
        }
        return Begin(
            state,
            expired,
            CloseReason.Expired,
            CloseFollow.Sweep,
            facts,
            sessions with { Maintenance = new MaintenanceRun(null, []) },
            effects
        );
    }

    private static bool HasLiveCliSocket(SocketsState sockets, string sessionId)
    {
        foreach (var connection in sockets.Connections)
        {
            if (connection.Kind == SocketKind.Cli && connection.HasCapability(sessionId))
                return true;
        }
        return false;
    }

    private static ReduceResult WalCounted(DaemonState state, long pages, MessageFacts facts)
    {
        if (state.Sessions.Maintenance is null)
            return Unchanged(state);
        var config = state.Sessions.Config;
        return new ReduceResult(
            state,
            [new MaintainArchive(facts.Now, (int)Math.Clamp(config.ArchiveMaxRows, 0, int.MaxValue), config.ArchiveTtlMs, pages, SessionsState.WalCheckpointPageThreshold)]
        );
    }

    private static ReduceResult CloseFailed(DaemonState state) =>
        MaintenanceFailed(state with { Sessions = state.Sessions with { CloseAborted = true } });

    private static ReduceResult MaintenanceFailed(DaemonState state)
    {
        if (state.Sessions.Maintenance is not { } run)
            return Unchanged(state);
        var cleared = state with { Sessions = state.Sessions with { Maintenance = null } };
        return run.RequestId is { } requestId
            ? new ReduceResult(cleared, [new Respond(requestId, DaemonResponse.InternalError)])
            : new ReduceResult(cleared, []);
    }

    private static ReduceResult ArchiveMaintained(DaemonState state, ArchivePruned pruned, MessageFacts facts)
    {
        if (state.Sessions.Maintenance is not { } run)
            return Unchanged(state);
        var sessions = state.Sessions with { Maintenance = null };
        if (run.RequestId is { } requestId)
            return new ReduceResult(state with { Sessions = sessions }, [new Respond(requestId, HttpBodies.Closed(run.Closed))]);
        List<IDaemonEffect> effects = [];
        if (pruned.Counts.Sessions > 0)
            effects.Add(
                new WriteLog(
                    DaemonLogLevel.Info,
                    $"pruned {pruned.Counts.Sessions} archived session(s) and {pruned.Counts.Messages} message row(s)"
                )
            );
        if (facts.NowMs - sessions.LastRowPruneAt >= sessions.Config.RowPruneIntervalMs)
        {
            sessions = sessions with { LastRowPruneAt = facts.NowMs };
            effects.Add(new PruneAgentMessages(facts.Now));
            effects.Add(new PruneMessages(StoreLimits.MessageRetentionRowLimit));
            effects.Add(new PruneFeedItems(Jobs.JobsReducer.FeedItemRetentionRowLimit));
        }
        return new ReduceResult(state with { Sessions = sessions }, effects);
    }

    private static ReduceResult RowsPruned(DaemonState state, long count) =>
        count > 0
            ? Log(state, $"pruned {count} message(s) past the {StoreLimits.MessageRetentionRowLimit}-row per-session cap")
            : Unchanged(state);

    private static ReduceResult SweepFired(DaemonState state) =>
        state.Sessions.SweepArmed && state.Shutdown.Stage is null
            ? new ReduceResult(
                state,
                [new StartTimer(SweepKey, Due(SweepIntervalMs(state.Sessions.Config))), new Raise(new SweepTick())]
            )
            : Unchanged(state);

    private static ReduceResult NoteActivity(DaemonState state, MessageFacts facts)
    {
        if (state.Shutdown.Stage is not null)
            return Unchanged(state);
        List<IDaemonEffect> effects = [new CancelTimer(IdleKey)];
        var due = (long?)null;
        if (IdleInputs.Of(state, facts).IsIdle)
        {
            effects.Add(new StartTimer(IdleKey, Due(state.Sessions.Config.IdleTtlMs)));
            due = facts.NowMs + state.Sessions.Config.IdleTtlMs;
        }
        return new ReduceResult(state with { Sessions = state.Sessions with { IdleDueAt = due } }, effects);
    }

    private static ReduceResult IdleFired(DaemonState state, MessageFacts facts)
    {
        if (state.Shutdown.Stage is not null || state.Sessions.IdleDueAt is not { } due)
            return Unchanged(state);
        if (facts.NowMs < due)
            return new ReduceResult(state, [new StartTimer(IdleKey, Due(due - facts.NowMs))]);
        var sessions = state.Sessions with { IdleDueAt = null };
        if (!IdleInputs.Of(state, facts).IsIdle)
            return new ReduceResult(state with { Sessions = sessions }, []);
        return new ReduceResult(
            state with { Sessions = sessions },
            [new WriteLog(DaemonLogLevel.Info, IdleLogLine), new Raise(new ShutdownRequested("idle"))]
        );
    }

    public static PersistedSession ToPersisted(SessionRecord record) =>
        new()
        {
            SessionId = record.SessionId,
            Token = record.Token,
            Cwd = record.Cwd,
            AgentIdentity = record.AgentIdentity,
            FriendlyName = record.FriendlyName,
            Workset = record.Workset,
            Role = record.Role,
            State = record.State == SessionState.Active ? "active" : "closed",
            CliAttached = record.CliAttached,
            CreatedAt = record.CreatedAt,
            LastActivityAt = record.LastActivityAt,
            CliQuietSince = record.CliQuietSince,
            CliDetachedAt = record.CliDetachedAt,
            ClosedAt = record.ClosedAt,
        };

    private static SessionRecord FromPersisted(PersistedSession row, string friendlyName) =>
        new()
        {
            SessionId = row.SessionId,
            Token = row.Token,
            Cwd = row.Cwd,
            AgentIdentity = row.AgentIdentity,
            FriendlyName = friendlyName,
            Workset = row.Workset,
            Role = row.Role,
            CliAttached = row.CliAttached,
            CreatedAt = row.CreatedAt,
            LastActivityAt = row.LastActivityAt,
            CliQuietSince = row.CliQuietSince,
            CliDetachedAt = row.CliDetachedAt,
            ClosedAt = row.ClosedAt,
        };
}
