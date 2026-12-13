using Dg.Daemon.State;

namespace Dg.Daemon.Sessions;

public readonly record struct IdleInputs(int Sessions, int Sockets, int Jobs, int Services)
{
    public bool IsIdle => Sessions == 0 && Sockets == 0 && Jobs == 0 && Services == 0;

    public static IdleInputs Of(DaemonState state) => new(state.Sessions.ActiveCount, state.Sockets.OpenCount, 0, 0);
}
