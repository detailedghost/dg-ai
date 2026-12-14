namespace Dg.Daemon.Dispatch;

public sealed record DispatchState(int DaemonInFlight)
{
    public static DispatchState Empty { get; } = new(0);
}

public readonly record struct DispatchAdmitted(bool Ok, DispatchState State, string? Reason);

public static class DispatchAdmission
{
    public static DispatchAdmitted TryAdmitDaemonWide(DispatchState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        return state.DaemonInFlight >= DispatchLimits.MaxConcurrentDaemonWide
            ? new(false, state, $"daemon is at capacity (max {DispatchLimits.MaxConcurrentDaemonWide} concurrent invocations)")
            : new(true, state with { DaemonInFlight = state.DaemonInFlight + 1 }, null);
    }

    public static DispatchState ReleaseDaemonWide(DispatchState state)
    {
        ArgumentNullException.ThrowIfNull(state);
        return state.DaemonInFlight > 0 ? state with { DaemonInFlight = state.DaemonInFlight - 1 } : state;
    }
}
