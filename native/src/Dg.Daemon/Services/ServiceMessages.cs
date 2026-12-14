using System.Text;
using Dg.Daemon.State;

namespace Dg.Daemon.Services;

public enum ServiceFailKind
{
    Invalid,
    Conflict,
}

public sealed record ServiceStartRequested(string Label) : IDaemonMessage
{
    public long? RequestId { get; init; }
}

public sealed record ServiceStopRequested(string Label) : IDaemonMessage
{
    public long? RequestId { get; init; }
}

public sealed record ServicesAutostartRequested : IDaemonMessage;

/// <summary>The stop services stage of shutdown.</summary>
public sealed record StopAllServices : IDaemonMessage;

/// <summary>The preflight or the launch of a service child failed; ToString prints no reason.</summary>
public sealed record ServiceStartFailed(string Label, long RunId, string Reason) : IDaemonMessage
{
    public ServiceFailKind Kind { get; init; } = ServiceFailKind.Invalid;

    public bool AfterPreflight { get; init; }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Label = ").Append(Label).Append(", RunId = ").Append(RunId).Append(", Kind = ").Append(Kind);
        return true;
    }
}
