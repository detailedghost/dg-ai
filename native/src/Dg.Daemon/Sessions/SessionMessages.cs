using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Sessions;

public sealed record CwdResolved(long RequestId, string? Resolved) : IDaemonMessage;

public sealed record SessionTouched(string SessionId) : IDaemonMessage;

public sealed record CliAttached(string SessionId) : IDaemonMessage;

public sealed record CliQuiet(string SessionId) : IDaemonMessage;

public sealed record CliDetached(string SessionId) : IDaemonMessage;

public sealed record CloseSession(string SessionId, CloseReason Reason) : IDaemonMessage;

public sealed record CloseAllSessions(CloseReason Reason) : IDaemonMessage;

public sealed record SweepTick : IDaemonMessage;

public sealed record SessionClosed(string SessionId, CloseReason Reason) : IDaemonMessage;

public sealed record SessionsChanged(string SessionId) : IDaemonMessage;

public sealed record AgentGone(string SessionId) : IDaemonMessage;

public sealed record ResolveCwd(long RequestId, string Cwd) : IDaemonEffect;

public sealed record RemoveSessionToken(string SessionId) : IDaemonEffect;

public sealed record ClearDisconnectedSessions(long RequestId) : IDaemonMessage;

public sealed record CloseBegin(string SessionId, long ClosedAt) : IDaemonMessage;

public sealed record CloseCommitted(string SessionId, CloseReason Reason) : IDaemonMessage;

public sealed record SweepEvict : IDaemonMessage;

public sealed record WhenOpen(IDaemonEffect? Effect, IDaemonMessage? Message = null) : IGuardedEffect
{
    public static WhenOpen Run(IDaemonEffect effect) => new(effect);

    public static WhenOpen Step(IDaemonMessage message) => new(null, message);

    public bool Holds(DaemonState state) => !state.Sessions.CloseAborted;
}

public sealed record ActivityNoted : IDaemonMessage;

public sealed record SessionCreated(string SessionId, long RequestId, bool WaitForExtension = false) : IDaemonMessage;
