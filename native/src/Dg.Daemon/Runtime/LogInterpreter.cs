using Dg.Daemon.Log;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed class LogInterpreter(DaemonLogger logger) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is WriteLog;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        var line = (WriteLog)effect;
        switch (line.Level)
        {
            case DaemonLogLevel.Info:
                logger.Info(line.Text);
                break;
            case DaemonLogLevel.Warn:
                logger.Warn(line.Text);
                break;
            default:
                logger.Error(line.Text);
                break;
        }
        return null;
    }
}
