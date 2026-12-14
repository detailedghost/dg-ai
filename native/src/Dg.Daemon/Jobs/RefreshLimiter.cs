using System.Collections.Immutable;

namespace Dg.Daemon.Jobs;

public readonly record struct RefreshWindow(long Until, bool Running);

public readonly record struct RefreshClaim(RefreshLimiter Limiter, int? RetryAfterSeconds);

/// <summary>createRefreshLimiter of jobs/credential-refresh.ts as a value: one window for each credential name.</summary>
public sealed record RefreshLimiter(ImmutableDictionary<string, RefreshWindow> Windows)
{
    public const long WindowMs = 60_000;

    public static RefreshLimiter Empty { get; } = new(ImmutableDictionary<string, RefreshWindow>.Empty.WithComparers(StringComparer.Ordinal));

    public int Size => Windows.Count;

    public RefreshClaim Claim(string name, long now)
    {
        var windows = Windows;
        foreach (var (key, window) in Windows)
        {
            if (!window.Running && window.Until <= now)
                windows = windows.Remove(key);
        }
        if (windows.TryGetValue(name, out var held))
            return new(Changed(windows), (int)Math.Max(1, Math.Ceiling((held.Until - now) / 1000.0)));
        return new(new RefreshLimiter(windows.SetItem(name, new RefreshWindow(now + WindowMs, true))), null);
    }

    public RefreshLimiter Release(string name) =>
        Windows.TryGetValue(name, out var held) ? new(Windows.SetItem(name, held with { Running = false })) : this;

    private RefreshLimiter Changed(ImmutableDictionary<string, RefreshWindow> windows) => ReferenceEquals(windows, Windows) ? this : new(windows);
}
