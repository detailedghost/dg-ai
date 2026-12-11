using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public interface ITurnPorts
{
    MessageFacts FactsFor(IDaemonMessage message);

    void Observe(IDaemonEffect effect) { }

    IDaemonMessage? Execute(IDaemonEffect effect);

    void Log(DaemonLogLevel level, string text);
}
