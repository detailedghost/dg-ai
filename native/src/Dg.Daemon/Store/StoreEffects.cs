using Dg.Daemon.State;

namespace Dg.Daemon.Store;

public interface IStoreEffect : IDaemonEffect;

public sealed record EnsureSessionRow(string SessionId, DateTimeOffset At) : IStoreEffect;

public sealed record SaveSession(PersistedSession Session) : IStoreEffect;

public sealed record LoadSessions : IStoreEffect;

public sealed record ArchiveSession(PersistedSession Session, string Reason, DateTimeOffset At) : IStoreEffect;

public sealed record PruneArchive(DateTimeOffset At, int MaxRows, long TtlMs) : IStoreEffect;

public sealed record MaintainArchive(DateTimeOffset At, int MaxRows, long TtlMs, long WalPages, long WalThreshold) : IStoreEffect;

public sealed record WalPageCount : IStoreEffect;

public sealed record CheckpointPassive : IStoreEffect;

public sealed record InsertMessage(string SessionId, string Id, string Role, string Body, DateTimeOffset At) : IStoreEffect
{
    public string? AttachmentId { get; init; }

    public string? SubagentName { get; init; }
}

public sealed record ClaimNext(string SessionId, DateTimeOffset At) : IStoreEffect;

public sealed record AckMessage(string SessionId, string ClaimId, DateTimeOffset At) : IStoreEffect;

public sealed record PeekAll(string SessionId) : IStoreEffect;

public sealed record PeekTail(string SessionId, int Limit) : IStoreEffect;

public sealed record PeekTailForHistory(string SessionId, int OverheadBytes, int MaxRows) : IStoreEffect;

public sealed record PruneMessages(int Limit) : IStoreEffect;

public sealed record RecoverStaleClaims : IStoreEffect;

public sealed record InsertStatusEvent(string SessionId, string State, DateTimeOffset At) : IStoreEffect;

public sealed record PeekStatusEvents(string SessionId) : IStoreEffect;

public sealed record CloseStores : IStoreEffect;
