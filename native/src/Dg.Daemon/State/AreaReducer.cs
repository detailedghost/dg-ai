namespace Dg.Daemon.State;

public sealed class AreaReducer(string name, Func<IDaemonMessage, bool> handles, Reducer reduce)
{
    public string Name { get; } = name;

    public bool Handles(IDaemonMessage message) => handles(message);

    public ReduceResult Reduce(DaemonState state, IDaemonMessage message, MessageFacts facts) =>
        reduce(state, message, facts);
}
