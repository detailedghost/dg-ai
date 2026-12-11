using Dg.Core.Credentials;

namespace Dg.Daemon.Store;

public sealed record PersistedSession
{
    public required string SessionId { get; init; }
    public required Secret Token { get; init; }
    public required string Cwd { get; init; }
    public required string AgentIdentity { get; init; }
    public string? FriendlyName { get; init; }
    public string? Workset { get; init; }
    public required string Role { get; init; }
    public required string State { get; init; }
    public required bool CliAttached { get; init; }
    public required long CreatedAt { get; init; }
    public required long LastActivityAt { get; init; }
    public long? CliQuietSince { get; init; }
    public long? CliDetachedAt { get; init; }
    public long? ClosedAt { get; init; }
}

public sealed record ClaimedMessage(
    string ClaimId,
    long Seq,
    string Id,
    string SessionId,
    string Role,
    string Body,
    string CreatedAt,
    string? AttachmentId,
    string? SubagentName
);

public sealed record PeekedMessage(
    long Seq,
    string Id,
    string Role,
    string Body,
    string CreatedAt,
    string? AttachmentId,
    string? SubagentName
);

public sealed record StatusEvent(long Seq, string State, string CreatedAt);

public sealed record ArchivePruneCounts(int Sessions, int Messages);

internal sealed record RawMessageRow(
    long Seq,
    string Id,
    string Role,
    string CreatedAt,
    byte[] Ciphertext,
    byte[] Nonce,
    byte[] Tag,
    string? AttachmentId,
    string? SubagentName
);

internal sealed record RawStatusRow(long Seq, string CreatedAt, byte[] Ciphertext, byte[] Nonce, byte[] Tag);

internal sealed record RawSessionRow(
    string Id,
    string? Workset,
    string? Role,
    string? Cwd,
    string? AgentIdentity,
    string? FriendlyName,
    long CliAttached,
    long? CreatedAtMs,
    long? LastActivityAt,
    long? CliQuietSince,
    long? CliDetachedAt,
    long? ClosedAt,
    byte[] Ciphertext,
    byte[] Nonce,
    byte[] Tag
);
