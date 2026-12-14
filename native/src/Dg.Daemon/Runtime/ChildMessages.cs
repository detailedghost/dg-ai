using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Process;
using Dg.Daemon.State;

namespace Dg.Daemon.Runtime;

public enum ChildStream
{
    Stdout,
    Stderr,
}

/// <summary>Starts a child in its own process group; output is scrubbed of each value before it becomes a message.</summary>
public sealed record StartChild(string Key, ProcessStart Start) : IDaemonEffect
{
    public IReadOnlyList<Secret> Values { get; init; } = [];

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Key = ").Append(Key).Append(", Program = ").Append(Start.Program);
        return true;
    }
}

/// <summary>Sends SIGTERM to the child's group, then SIGKILL after the grace.</summary>
public sealed record KillChild(string Key, int GraceMs = ChildInterpreter.DefaultGraceMs) : IDaemonEffect;

/// <summary>Gives the child back the output credit of one ChildOutput it posted.</summary>
public sealed record AckChildOutput(string Key) : IDaemonEffect;

public sealed record ChildOutput(string Key, ChildStream Stream, ReadOnlyMemory<byte> Data) : IDaemonMessage
{
    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Key = ").Append(Key).Append(", Stream = ").Append(Stream).Append(", Bytes = ").Append(Data.Length);
        return true;
    }
}

public sealed record ChildExited(string Key, int ExitCode) : IDaemonMessage;
