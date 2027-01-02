using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public interface IRelaySubscription
{
    void Close();
}

public interface IRelayPool
{
    IRelaySubscription Subscribe(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        Action<NostrEvent> onEvent
    );

    ValueTask<IReadOnlyList<NostrEvent>> QueryAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    );

    /// <summary>Returns within <paramref name="maxWait"/>, the connections included, with the events that arrived.</summary>
    async ValueTask<RelayAnswer> QueryAnsweredAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    ) => new(await QueryAsync(relays, filter, maxWait, cancellationToken), true);

    ValueTask<IReadOnlyList<PublishAck>> PublishAsync(
        IReadOnlyList<string> relays,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    );

    /// <summary>Waits until each started publish has left for its relay, or until <paramref name="limit"/>.</summary>
    ValueTask FlushAsync(TimeSpan limit) => ValueTask.CompletedTask;

    void Close(IReadOnlyList<string> relays);
}

/// <summary>Query events, and if every relay ended its answer.</summary>
public sealed record RelayAnswer(IReadOnlyList<NostrEvent> Events, bool Complete)
{
    /// <summary>True when no relay ended its answer.</summary>
    public bool IsSilent { get; init; }
}
