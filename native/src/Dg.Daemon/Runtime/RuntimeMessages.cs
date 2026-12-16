using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public sealed record EffectFailed(IDaemonEffect Effect, string Reason) : IDaemonMessage;

public sealed record TimerFired(string Key) : IDaemonMessage;

public sealed record StartTimer(string Key, TimeSpan Due) : IDaemonEffect;

public sealed record CancelTimer(string Key) : IDaemonEffect;

public sealed record SendFrame(long SocketId, ReadOnlyMemory<byte> Payload) : IDaemonEffect
{
    public long? CompletionKey { get; init; }
}

public sealed record SendCompleted(long Key) : IDaemonMessage;

/// <summary>Posted before <see cref="SendCompleted"/> when a keyed send threw, found no lane or met a closed queue.</summary>
public sealed record SendFailed(long Key) : IDaemonMessage;

public sealed record CloseSocket(long SocketId, int Code, string Reason) : IDaemonEffect;

public enum DaemonLogLevel
{
    Info,
    Warn,
    Error,
}

public sealed record WriteLog(DaemonLogLevel Level, string Text) : IDaemonEffect;
