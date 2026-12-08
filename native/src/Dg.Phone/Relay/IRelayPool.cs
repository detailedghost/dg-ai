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

    ValueTask<IReadOnlyList<PublishAck>> PublishAsync(
        IReadOnlyList<string> relays,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    );

    void Close(IReadOnlyList<string> relays);
}
