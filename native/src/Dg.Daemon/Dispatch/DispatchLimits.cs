using Dg.Core.Json;

namespace Dg.Daemon.Dispatch;

public static class DispatchLimits
{
    public const int MaxTimeoutMs = 30_000;
    public const int MaxOutputBytes = 262_144;
    public const int MaxConcurrentPerSession = 2;
    public const int MaxConcurrentDaemonWide = 8;
    public const int MaxInvocationsPerMinute = 60;
    public const int KillGraceMs = 500;
    public const int RateWindowMs = 60_000;
    public const string SchedulerSessionId = "__scheduler__";

    /// <summary>resolveLimits: each override that is a finite number of zero or more, capped at its ceiling.</summary>
    public static ResolvedLimits Resolve(JsValue? overrides) =>
        new(
            Clamp(overrides, "timeoutMs", MaxTimeoutMs),
            Clamp(overrides, "maxOutputBytes", MaxOutputBytes),
            Clamp(overrides, "maxConcurrentPerSession", MaxConcurrentPerSession),
            Clamp(overrides, "maxInvocationsPerMinute", MaxInvocationsPerMinute)
        );

    private static double Clamp(JsValue? overrides, string name, double max) =>
        overrides is { Kind: JsKind.Object }
        && overrides.TryGetProperty(name, out var value)
        && value is { Kind: JsKind.Number }
        && value.AsNumber() is var number
        && double.IsFinite(number)
        && number >= 0
            ? Math.Min(number, max)
            : max;
}

public sealed record ResolvedLimits(double TimeoutMs, double MaxOutputBytes, double MaxConcurrentPerSession, double MaxInvocationsPerMinute);
