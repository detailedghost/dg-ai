using Dg.Daemon.State;

namespace Dg.Daemon.Serve;

public sealed record Started : IDaemonMessage;

public sealed record ShutdownRequested(string Signal) : IDaemonMessage;

public sealed record ShutdownStageDone(ShutdownStage Stage) : IDaemonMessage;

public sealed record RemoveOwnPidFile(string InstanceId) : IDaemonEffect;

public sealed record ExitProcess(int Code) : IDaemonEffect;
