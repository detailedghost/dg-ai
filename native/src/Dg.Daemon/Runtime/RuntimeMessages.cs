using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed record EffectFailed(IDaemonEffect Effect, string Reason) : IDaemonMessage;

public sealed record TimerFired(string Key) : IDaemonMessage;

public sealed record StartTimer(string Key, TimeSpan Due) : IDaemonEffect;

public sealed record CancelTimer(string Key) : IDaemonEffect;

public sealed record SendFrame(long SocketId, string Text) : IDaemonEffect;

public enum DaemonLogLevel
{
    Info,
    Warn,
    Error,
}

public sealed record WriteLog(DaemonLogLevel Level, string Text) : IDaemonEffect;
