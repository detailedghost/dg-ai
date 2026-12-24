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

    void Close(IReadOnlyList<string> relays);
}

public sealed record RelayAnswer(IReadOnlyList<NostrEvent> Events, bool Answered);
