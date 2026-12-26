using Dg.Core.Credentials;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

public sealed record AckFrame
{
    public string Type { get; init; } = "ack";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string MessageId { get; init; }
}

public sealed record AgentMessageFrame
{
    public string Type { get; init; } = "agent-message";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string Body { get; init; }

    public string? AttachmentId { get; init; }
}

public sealed record ProgressFrame
{
    public string Type { get; init; } = "progress";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string State { get; init; }
}

public sealed record CommandResultFrame
{
    public string Type { get; init; } = "command-result";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required bool Ok { get; init; }

    public string? Output { get; init; }

    public string? Error { get; init; }
}

public sealed record ManifestPublishFrame
{
    public string Type { get; init; } = "manifest-publish";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required JsValue Commands { get; init; }
}

public sealed record SessionSummary
{
    public required string SessionId { get; init; }

    public required string AgentIdentity { get; init; }

    public string? FriendlyName { get; init; }

    public required string Role { get; init; }

    public string? Workset { get; init; }

    public string? Presence { get; init; }
}

public sealed record SessionListFrame
{
    public string Type { get; init; } = "session-list";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required IReadOnlyList<SessionSummary> Sessions { get; init; }
}

public sealed record NewSession
{
    public required string SessionId { get; init; }

    public required Secret Token { get; init; }
}

public sealed record SessionPendingFrame
{
    public string Type { get; init; } = "session-pending";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required NewSession NewSession { get; init; }
}

public sealed record SessionClosedFrame
{
    public string Type { get; init; } = "session-closed";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;
}

public sealed record SessionDisconnectedFrame
{
    public string Type { get; init; } = "session-disconnected";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;
}

public sealed record HistoryResponseFrame
{
    public string Type { get; init; } = "history-response";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required JsValue Messages { get; init; }
}

public sealed record ErrorFrame
{
    public string Type { get; init; } = "error";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string Message { get; init; }

    public string? Code { get; init; }
}

public sealed record ConfigResultFrame
{
    public string Type { get; init; } = "config-result";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string Key { get; init; }

    public JsValue? Value { get; init; }

    public string? Error { get; init; }
}

public sealed record OverwatchLane
{
    public required string Chat { get; init; }

    public required string Task { get; init; }

    public required string Stage { get; init; }

    public string? Mr { get; init; }

    public string? Eta { get; init; }

    public string? Next { get; init; }

    public string? Url { get; init; }

    public required string Kind { get; init; }

    public required string Publisher { get; init; }

    public required string UpdatedAt { get; init; }

    private bool PrintMembers(System.Text.StringBuilder builder)
    {
        builder.Append("Stage = ").Append(Stage).Append(", Kind = ").Append(Kind).Append(", UpdatedAt = ").Append(UpdatedAt);
        return true;
    }
}

public sealed record OverwatchMerge
{
    public required string Mr { get; init; }

    public required string Title { get; init; }

    public required string At { get; init; }

    private bool PrintMembers(System.Text.StringBuilder builder)
    {
        builder.Append("At = ").Append(At);
        return true;
    }
}

public sealed record OverwatchBoard
{
    public string? GoLive { get; init; }

    public string? GoNoGo { get; init; }

    public required IReadOnlyList<OverwatchLane> Lanes { get; init; }

    public required IReadOnlyList<OverwatchMerge> Merges { get; init; }
}

public sealed record OverwatchStateFrame
{
    public string Type { get; init; } = "overwatch-state";

    public string SessionId { get; init; } = ChatFormat.OverwatchSessionId;

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required OverwatchBoard Board { get; init; }
}

public sealed record OverwatchOpenFrame
{
    public string Type { get; init; } = "overwatch-open";

    public string SessionId { get; init; } = ChatFormat.OverwatchSessionId;

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string RequestId { get; init; }
}

public sealed record PwExtCredentialStoredFrame
{
    public string Type { get; init; } = "pw-ext-credential-stored";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string RequestId { get; init; }

    public required bool Ok { get; init; }

    public string? Name { get; init; }

    public string? Error { get; init; }
}

public sealed record PwExtCredentialValueFrame
{
    public string Type { get; init; } = "pw-ext-credential-value";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required string RequestId { get; init; }

    public required bool Ok { get; init; }

    public Secret? Value { get; init; }

    public bool? Checked { get; init; }

    public string? Error { get; init; }
}

public sealed record PhiSitesFrame
{
    public string Type { get; init; } = "phi-sites";

    public required string SessionId { get; init; }

    public int ProtocolVersion { get; init; } = ChatFormat.ProtocolVersion;

    public required IReadOnlyList<string> Sites { get; init; }

    public required bool Readable { get; init; }
}
