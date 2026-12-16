namespace Dg.Daemon.Sessions;

public readonly record struct ReapSnapshot(
    SessionState State,
    long CreatedAt,
    long LastActivityAt,
    bool CliAttached,
    long? CliDetachedAt,
    bool Exempt
);

public readonly record struct ReapLimits(long SessionTtlMs, long AgentGoneMs);

public readonly record struct ClaimSnapshot(bool CliAttached, long? CliQuietSince, bool SocketOpen);

public static class Liveness
{
    public const long DefaultAgentGoneMs = 60_000;
    public const long DefaultCliReattachGraceMs = 24L * 60 * 60 * 1000;

    public static bool ShouldReapSession(ReapSnapshot snapshot, long now, ReapLimits limits)
    {
        if (snapshot.State != SessionState.Active || snapshot.Exempt || snapshot.CliAttached)
            return false;
        return snapshot.CliDetachedAt is { } detachedAt
            ? now - detachedAt >= limits.AgentGoneMs
            : now - snapshot.LastActivityAt >= limits.SessionTtlMs;
    }

    public static bool ShouldReleaseClaim(ClaimSnapshot snapshot, long now, long graceMs) =>
        !snapshot.SocketOpen
        && snapshot.CliAttached
        && snapshot.CliQuietSince is { } quietSince
        && now - quietSince >= graceMs;

    public static bool IsManuallyClearable(SessionState state, bool cliAttached) =>
        state == SessionState.Active && !cliAttached;
}
