namespace Dg.Daemon.State;

public sealed record ReduceResult(DaemonState State, IReadOnlyList<IDaemonEffect> Effects);

public delegate ReduceResult Reducer(DaemonState state, IDaemonMessage message, MessageFacts facts);
