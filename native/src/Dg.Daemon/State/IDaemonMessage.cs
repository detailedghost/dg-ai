namespace Dg.Daemon.State;

public interface IDaemonMessage;

public interface IDaemonEffect;

public sealed record Raise(IDaemonMessage Message) : IDaemonEffect;
