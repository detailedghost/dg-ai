using Dg.Daemon.Jobs;
using Dg.Daemon.State;

namespace Dg.Daemon.Sessions;

public readonly record struct IdleInputs(int Sessions, int Sockets, int Jobs, int Services)
{
    public bool IsIdle => Sessions == 0 && Sockets == 0 && Jobs == 0 && Services == 0;

    /// <summary>Sessions and sockets only, for callers that hold no config fact.</summary>
    public static IdleInputs Of(DaemonState state) => new(state.Sessions.ActiveCount, state.Sockets.OpenCount, 0, 0);

    public static IdleInputs Of(DaemonState state, MessageFacts facts)
    {
        ArgumentNullException.ThrowIfNull(state);
        return new(
            state.Sessions.ActiveCount,
            state.Sockets.OpenCount,
            JobTable.EnabledScheduled(facts.JobsConfig, facts.Now, state.Jobs.Zone),
            state.Services.RunningCount
        );
    }
}
