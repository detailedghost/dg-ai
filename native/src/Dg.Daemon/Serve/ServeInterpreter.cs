using Dg.Core.Daemon;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Serve;

public sealed class ServeInterpreter(string pidPath, ServeControl control) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is RemoveOwnPidFile or ForgetRun or ExitProcess or FailServe;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case RemoveOwnPidFile remove:
                PidFile.RemoveOwnedBy(pidPath, Environment.ProcessId, remove.InstanceId);
                return new ShutdownStageDone(ShutdownStage.RemovePidFile);
            case ForgetRun:
                RunMark.Forget(Path.GetDirectoryName(pidPath)!, Environment.ProcessId);
                return null;
            case FailServe fail:
                control.Fail(fail.Code);
                return null;
            case ExitProcess exit:
                control.Exit(exit.Code);
                return null;
            default:
                return null;
        }
    }
}
