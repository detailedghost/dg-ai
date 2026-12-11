using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public interface IMessagePoster
{
    void Post(IDaemonMessage message);
}

public interface IEffectInterpreter
{
    bool Handles(IDaemonEffect effect);

    IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster);
}
