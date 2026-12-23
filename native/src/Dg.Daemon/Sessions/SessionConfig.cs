using Dg.Core.Json;

namespace Dg.Daemon.Sessions;

public sealed record SessionConfig
{
    public const long DefaultIdleTtlMs = 86_400_000;
    public const long MaxExtensionLinkWaitMs = 60_000;

    public double MaxSessions { get; init; } = 256;
    public long SessionTtlMs { get; init; } = DefaultIdleTtlMs;
    public long AgentGoneMs { get; init; } = Liveness.DefaultAgentGoneMs;
    public long CliReattachGraceMs { get; init; } = Liveness.DefaultCliReattachGraceMs;
    public long ArchiveMaxRows { get; init; } = 100;
    public long ArchiveTtlMs { get; init; } = 604_800_000;
    public long IdleTtlMs { get; init; } = DefaultIdleTtlMs;
    public long RowPruneIntervalMs { get; init; } = 3_600_000;
    public long ClosedRetentionMs { get; init; } = 600_000;
    public long ExtensionLinkWaitMs { get; init; } = 5_000;

    public static SessionConfig FromEnv(IReadOnlyDictionary<string, string?> env)
    {
        ArgumentNullException.ThrowIfNull(env);
        var defaults = new SessionConfig();
        return new SessionConfig
        {
            MaxSessions = ReadNumber(env, "DG_MAX_SESSIONS", defaults.MaxSessions),
            SessionTtlMs = Read(env, "DG_SESSION_TTL_MS", defaults.SessionTtlMs),
            AgentGoneMs = Read(env, "DG_AGENT_GONE_MS", defaults.AgentGoneMs),
            CliReattachGraceMs = Read(env, "DG_CLI_REATTACH_GRACE_MS", defaults.CliReattachGraceMs),
            ArchiveMaxRows = Read(env, "DG_ARCHIVE_MAX_ROWS", defaults.ArchiveMaxRows),
            ArchiveTtlMs = Read(env, "DG_ARCHIVE_TTL_MS", defaults.ArchiveTtlMs),
            IdleTtlMs = Read(env, "DG_IDLE_TTL_MS", defaults.IdleTtlMs),
            ExtensionLinkWaitMs = Math.Clamp(Read(env, "DG_EXTENSION_LINK_WAIT_MS", defaults.ExtensionLinkWaitMs), 0, MaxExtensionLinkWaitMs),
        };
    }

    private static double ReadNumber(IReadOnlyDictionary<string, string?> env, string name, double fallback)
    {
        if (!env.TryGetValue(name, out var raw) || raw is null)
            return fallback;
        var parsed = JsNumberParser.Parse(raw);
        return double.IsFinite(parsed) ? parsed : fallback;
    }

    private static long Read(IReadOnlyDictionary<string, string?> env, string name, long fallback)
    {
        if (!env.TryGetValue(name, out var raw) || raw is null)
            return fallback;
        var parsed = JsNumberParser.Parse(raw);
        return double.IsFinite(parsed) ? (long)Math.Clamp(Math.Truncate(parsed), long.MinValue, long.MaxValue) : fallback;
    }
}
