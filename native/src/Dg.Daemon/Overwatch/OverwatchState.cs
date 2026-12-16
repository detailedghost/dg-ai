using System.Collections.Immutable;
using System.Text;
using Dg.Daemon.Sockets;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Overwatch;

/// <summary>A cli-overwatch-* frame that passed parseCliFrame on a /cli socket; its facts carry the random block and the pin.</summary>
public sealed record OverwatchRequested(long SocketId, string SessionId, ACliFrame Frame) : IDaemonMessage;

/// <summary>An overwatch-open-result from an extension peer.</summary>
public sealed record OverwatchOpenAnswered(long SocketId, string RequestId, bool Ok, string? Error) : IDaemonMessage;

/// <summary>One cli-overwatch-open that waits for an extension; a closed socket stays in <see cref="Remaining"/> until the timer.</summary>
public sealed record OpenRequest(string RequestId, long CliSocketId, string SessionId, ImmutableList<long> Remaining);

/// <summary>The step of an overwatch request whose store call is running in this turn.</summary>
public abstract record AOverwatchStep;

public sealed record MutationCheck(long SocketId, string SessionId, ACliFrame Frame, string Publisher, DateTimeOffset Now, string NotifyId, ImmutableList<long> Extensions)
    : AOverwatchStep;

public sealed record MutationWrite(long SocketId, string SessionId, string Operation, DateTimeOffset Now, string NotifyId, ImmutableList<long> Extensions) : AOverwatchStep;

public sealed record MutationFresh(long SocketId, string SessionId, string Operation, bool Broadcast, string NotifyId, ImmutableList<long> Extensions, DateTimeOffset Now)
    : AOverwatchStep;

public sealed record MutationNotified(long SocketId, string Operation, OverwatchBoard Board) : AOverwatchStep
{
    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SocketId = ").Append(SocketId).Append(", Operation = ").Append(Operation);
        return true;
    }
}

public sealed record SnapshotRead(long SocketId) : AOverwatchStep;

public sealed record HttpBoard(long RequestId) : AOverwatchStep;

public sealed record HttpAction(long RequestId, string Chat, string Action, string? Note, string Id, DateTimeOffset Now) : AOverwatchStep
{
    protected override bool PrintMembers(StringBuilder builder)
    {
        builder.Append("RequestId = ").Append(RequestId).Append(", Action = ").Append(Action);
        return true;
    }
}

public sealed record HttpActionQueued(long RequestId) : AOverwatchStep;

/// <summary>What Bun keeps in memory for overwatch: the open requests; the step slot only spans one turn.</summary>
public sealed record OverwatchState
{
    public static OverwatchState Empty { get; } = new();

    public AOverwatchStep? Step { get; init; }

    public ImmutableDictionary<string, OpenRequest> Opens { get; init; } = ImmutableDictionary<string, OpenRequest>.Empty.WithComparers(StringComparer.Ordinal);
}
