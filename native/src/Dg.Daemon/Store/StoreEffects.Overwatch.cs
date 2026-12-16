using System.Text;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Store;

public interface IOverwatchStoreEffect : IStoreEffect;

/// <summary>getBoard: lanes, the merges of the local day of <paramref name="At"/> and the launch times.</summary>
public sealed record ReadOverwatchBoard(DateTimeOffset At) : IOverwatchStoreEffect;

public sealed record OverwatchBoardRead(OverwatchBoard Board) : IDaemonMessage
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Lanes = ").Append(Board.Lanes.Count).Append(", Merges = ").Append(Board.Merges.Count);
        return true;
    }
}

public sealed record UpsertOverwatchLane(OverwatchLane Lane) : IOverwatchStoreEffect;

public sealed record RemoveOverwatchLane(string Chat) : IOverwatchStoreEffect
{
    private bool PrintMembers(StringBuilder builder) => false;
}

public sealed record OverwatchLaneRemoved(bool Removed) : IDaemonMessage;

public sealed record AddOverwatchMerge(string Mr, string Title, DateTimeOffset At) : IOverwatchStoreEffect
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("At = ").Append(DaemonDb.Iso(At));
        return true;
    }
}

public sealed record SetOverwatchLaunch(string GoLive, string? GoNoGo) : IOverwatchStoreEffect;

/// <summary>Writes the invocation row before the child runs, with empty output, as Bun does.</summary>
public sealed record InsertCommandInvocation(string SessionId, string Id, IReadOnlyList<string> Argv, string Label, DateTimeOffset At) : IStoreEffect
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SessionId = ").Append(SessionId).Append(", Id = ").Append(Id).Append(", Label = ").Append(Label).Append(", Argv = ").Append(Argv.Count);
        return true;
    }
}

public sealed record CommandInvocationInserted(string Id, long Seq) : IDaemonMessage;

public sealed record UpdateCommandInvocationResult(long Seq, string SessionId, string Id, string Stdout, string Stderr, bool Truncated) : IStoreEffect
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Seq = ").Append(Seq).Append(", SessionId = ").Append(SessionId).Append(", Id = ").Append(Id).Append(", Truncated = ").Append(Truncated);
        return true;
    }
}
