using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public interface IGuardedEffect : IDaemonEffect
{
    IDaemonEffect? Effect { get; }

    IDaemonMessage? Message { get; }

    bool Holds(DaemonState state);
}
