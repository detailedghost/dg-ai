using Dg.Daemon.State;

namespace Dg.Daemon.Store;

public sealed record StoreAcked(IStoreEffect Effect) : IDaemonMessage;

public sealed record SessionsLoaded(IReadOnlyList<PersistedSession> Sessions) : IDaemonMessage;

public sealed record MessageInserted(string SessionId, long Seq) : IDaemonMessage;

public sealed record StatusEventInserted(string SessionId, long Seq) : IDaemonMessage;

public sealed record MessageClaimed(string SessionId, ClaimedMessage? Message) : IDaemonMessage;

public sealed record MessageAckResult(string SessionId, bool Acked) : IDaemonMessage;

public sealed record MessagesPeeked(string SessionId, IReadOnlyList<PeekedMessage> Messages) : IDaemonMessage;

public sealed record StatusEventsPeeked(string SessionId, IReadOnlyList<StatusEvent> Events) : IDaemonMessage;

public sealed record CountResult(IStoreEffect Effect, long Count) : IDaemonMessage;

public sealed record ArchivePruned(ArchivePruneCounts Counts) : IDaemonMessage;
