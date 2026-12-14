namespace Dg.Daemon.Relay;

public enum RelayFeatureId
{
    Inbox,
    Proto,
    PwExt,
}

public enum RelayRole
{
    CliRequest,
    CliResult,
    CliCancel,
    BrowserRequest,
    BrowserResult,
    BrowserCancel,
    BrowserProgress,
}

public enum RelayOutcomeKind
{
    Ok,
    Error,
    Timeout,
    Canceled,
    Closed,
    Disconnected,
}

public enum RelayPeer
{
    None,
    Requester,
    Extension,
}

public readonly record struct RelayOutcome(RelayOutcomeKind Kind, RelayPeer Peer = RelayPeer.None);

public readonly record struct RelayRoute(RelayFeatureId Feature, RelayRole Role);

public enum RelayCheckKind
{
    Active,
    PendingDuplicate,
    Replay,
    Cap,
    Peers,
    Burn,
    Version,
    Supports,
}

[Flags]
public enum RelayCounter
{
    None = 0,
    SessionIds = 1,
    Pending = 2,
    Requester = 4,
}

public sealed record RelayCheck(RelayCheckKind Kind, string? Refusal = null)
{
    public RelayCounter Of { get; init; }

    public string? Multiple { get; init; }

    public string? RefuseOtherRequester { get; init; }
}

public readonly record struct RelayCaps(int Pending, int PerRequester, int SessionIds);

public sealed record RelayStrings
{
    public required string ActiveRequired { get; init; }

    public required string SessionClosed { get; init; }

    public required string RequesterDisconnected { get; init; }

    public required string ExtensionDisconnected { get; init; }

    public required string SendFailed { get; init; }

    public string? Canceled { get; init; }

    public string? RejectedPrefix { get; init; }

    public string? UnreadableFailAll { get; init; }

    public string? OversizedReason { get; init; }

    public bool StopAfterOversized { get; init; }
}
