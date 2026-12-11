using Dg.Core.Credentials;

namespace Dg.Daemon.Sessions;

public enum SessionState
{
    Active,
    Closed,
}

public enum CloseReason
{
    Cli,
    Canvas,
    DaemonShutdown,
    Expired,
}

public static class CloseReasons
{
    public static string Wire(CloseReason reason) =>
        reason switch
        {
            CloseReason.Cli => "cli",
            CloseReason.Canvas => "canvas",
            CloseReason.DaemonShutdown => "daemon-shutdown",
            _ => "expired",
        };
}

public sealed record SessionRecord
{
    public required string SessionId { get; init; }
    public required Secret Token { get; init; }
    public required string Cwd { get; init; }
    public required string AgentIdentity { get; init; }
    public required string FriendlyName { get; init; }
    public string? Workset { get; init; }
    public required string Role { get; init; }
    public SessionState State { get; init; } = SessionState.Active;
    public bool CliAttached { get; init; }
    public long CreatedAt { get; init; }
    public long LastActivityAt { get; init; }
    public long? CliQuietSince { get; init; }
    public long? CliDetachedAt { get; init; }
    public long? ClosedAt { get; init; }

    public string Presence => CliAttached ? "cli" : CliDetachedAt is not null ? "gone" : "idle";
}

public sealed record SessionSummary(
    string SessionId,
    string AgentIdentity,
    string FriendlyName,
    string Role,
    string Presence,
    string? Workset
);
