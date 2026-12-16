using System.Collections.Immutable;
using System.Text;

namespace Dg.Daemon.Relay;

/// <summary>The fields of a CLI request that the relay reads after the send; the request body itself stays out of state.</summary>
public sealed record RelayCliFacts(string RequestId, double? TimeoutMs)
{
    public string? Verb { get; init; }

    public string? AssetId { get; init; }

    public string? Phase { get; init; }

    public string? MarkedUrl { get; init; }
}

public sealed record PendingRelay(RelayFeatureId Feature, string SessionId, string RequestId, long Requester, long Extension, double TimeoutMs, RelayCliFacts Cli)
{
    public required long SendKey { get; init; }

    public string? LastStatus { get; init; }

    public string TimerKey => RelayKeys.Timer(Feature, SessionId, RequestId);
}

public sealed record FeatureRelayState
{
    public static FeatureRelayState Empty { get; } = new();

    public ImmutableList<PendingRelay> Pending { get; init; } = [];

    public ImmutableDictionary<string, ImmutableHashSet<string>> Used { get; init; } = ImmutableDictionary.Create<string, ImmutableHashSet<string>>(StringComparer.Ordinal);

    public PendingRelay? Find(string sessionId, string requestId)
    {
        foreach (var entry in Pending)
        {
            if (string.Equals(entry.SessionId, sessionId, StringComparison.Ordinal) && string.Equals(entry.RequestId, requestId, StringComparison.Ordinal))
                return entry;
        }
        return null;
    }

    public int UsedCount(string sessionId) => Used.TryGetValue(sessionId, out var ids) ? ids.Count : 0;

    public bool IsUsed(string sessionId, string requestId) => Used.TryGetValue(sessionId, out var ids) && ids.Contains(requestId);

    public int PendingOf(long requester)
    {
        var mine = 0;
        foreach (var entry in Pending)
        {
            if (entry.Requester == requester)
                mine++;
        }
        return mine;
    }

    public FeatureRelayState Burn(string sessionId, string requestId) =>
        this with
        {
            Used = Used.SetItem(sessionId, (Used.TryGetValue(sessionId, out var ids) ? ids : ImmutableHashSet.Create<string>(StringComparer.Ordinal)).Add(requestId)),
        };

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Pending = ").Append(Pending.Count).Append(", Sessions = ").Append(Used.Count);
        return true;
    }
}

/// <summary>Test-only replacements for the prepare, timeout text and settled hooks; each is null in production.</summary>
internal sealed record RelayHookSeam
{
    public Func<RelayFeatureId, string?>? Prepare { get; init; }

    public Func<RelayFeatureId, string>? TimeoutText { get; init; }

    public Action<RelayFeatureId, RelayOutcome>? Settled { get; init; }
}

public sealed record RelayState
{
    public static RelayState Empty { get; } = new();

    public ImmutableDictionary<RelayFeatureId, FeatureRelayState> Features { get; init; } = ImmutableDictionary<RelayFeatureId, FeatureRelayState>.Empty;

    public ImmutableHashSet<string> Revoked { get; init; } = ImmutableHashSet.Create<string>(StringComparer.Ordinal);

    public long NextKey { get; init; } = RelayKeys.FirstSendKey;

    internal RelayHookSeam? Hooks { get; init; }

    public FeatureRelayState Of(RelayFeatureId feature) => Features.TryGetValue(feature, out var found) ? found : FeatureRelayState.Empty;

    public RelayState With(RelayFeatureId feature, FeatureRelayState next) => this with { Features = Features.SetItem(feature, next) };

    public PendingRelay? FindByKey(long sendKey)
    {
        foreach (var feature in RelayRoutes.Features)
        {
            foreach (var entry in Of(feature).Pending)
            {
                if (entry.SendKey == sendKey)
                    return entry;
            }
        }
        return null;
    }

    public PendingRelay? FindByTimer(string key)
    {
        foreach (var feature in RelayRoutes.Features)
        {
            foreach (var entry in Of(feature).Pending)
            {
                if (string.Equals(entry.TimerKey, key, StringComparison.Ordinal))
                    return entry;
            }
        }
        return null;
    }

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("Features = ").Append(Features.Count).Append(", Revoked = ").Append(Revoked.Count).Append(", NextKey = ").Append(NextKey);
        return true;
    }
}

public static class RelayKeys
{
    public const string TimerPrefix = "relay:";

    /// <summary>Browser-request completion keys start here so they never meet the Sockets keys or the negative exec keys.</summary>
    public const long FirstSendKey = long.MinValue;

    public static string Timer(RelayFeatureId feature, string sessionId, string requestId) =>
        $"{TimerPrefix}{RelayRoutes.NameOf(feature)}:{Encoding.UTF8.GetString(RelayFrames.Pair(sessionId, requestId))}";
}
