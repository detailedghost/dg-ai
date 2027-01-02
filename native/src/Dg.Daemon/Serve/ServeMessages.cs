using Dg.Daemon.Gate;
using Dg.Daemon.State;

namespace Dg.Daemon.Serve;

public sealed record Started : IDaemonMessage;

public sealed record ShutdownRequested(string Signal) : IDaemonMessage
{
    public const string HostFailed = "host-failed";
}

public sealed record ShutdownStageDone(ShutdownStage Stage) : IDaemonMessage;

public sealed record RemoveOwnPidFile(string InstanceId) : IDaemonEffect;

public sealed record ForgetRun : IDaemonEffect;

public sealed record ExitProcess(int Code) : IDaemonEffect;

public sealed record WriteActiveDaemon(ActiveDaemonRecord Record) : IDaemonEffect;

public sealed record RemoveActiveDaemon(string InstanceId) : IDaemonEffect;

public sealed record FailServe(int Code) : IDaemonEffect;
