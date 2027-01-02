using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Relay;

internal sealed class FakePool : IRelayPool, IAsyncDisposable
{
    private readonly List<Listener> _listeners = [];

    public ConcurrentLog<NostrEvent> Events { get; } = [];

    public ConcurrentLog<RelayFilter> Filters { get; } = [];

    public ConcurrentLog<IReadOnlyList<string>> Queried { get; } = [];

    public ConcurrentLog<IReadOnlyList<string>> Published { get; } = [];

    public ConcurrentLog<IReadOnlyList<string>> Closed { get; } = [];

    public ConcurrentLog<TimeSpan> Waits { get; } = [];

    public ConcurrentLog<TimeSpan> Confirms { get; } = [];

    public int SubscriptionCloses { get; private set; }

    public bool Deaf { get; set; }

    public bool ReplayOnSubscribe { get; set; }

    public ConcurrentLog<Action<NostrEvent>> Handlers { get; } = [];

    public Func<Exception?>? SubscribeFault { get; set; }

    public Func<string, NostrEvent, ValueTask<PublishAck>> Ack { get; set; } =
        (_, _) => ValueTask.FromResult(new PublishAck(true));

    public Func<
        IReadOnlyList<string>,
        RelayFilter,
        CancellationToken,
        ValueTask<IReadOnlyList<NostrEvent>>
    >? OnQuery { get; set; }

    public bool AnswersEveryQuery { get; set; } = true;

    public bool IsSilent { get; set; }

    public async ValueTask<RelayAnswer> QueryAnsweredAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    ) => new(await QueryAsync(relays, filter, maxWait, cancellationToken), AnswersEveryQuery) { IsSilent = IsSilent };

    public Func<Exception?>? PublishFault { get; set; }

    public bool IsDisposed { get; private set; }

    public ValueTask DisposeAsync()
    {
        IsDisposed = true;
        return ValueTask.CompletedTask;
    }

    public int LiveListeners => _listeners.Count;

    public IRelaySubscription Subscribe(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        Action<NostrEvent> onEvent
    )
    {
        if (SubscribeFault?.Invoke() is { } fault)
            throw fault;
        Queried.Add(relays);
        Filters.Add(filter);
        var listener = new Listener(filter, onEvent);
        _listeners.Add(listener);
        Handlers.Add(onEvent);
        if (ReplayOnSubscribe)
        {
            foreach (var value in Events.Where(filter.Matches))
                onEvent(value);
        }
        return new Handle(this, listener);
    }

    public ValueTask<IReadOnlyList<NostrEvent>> QueryAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    )
    {
        Queried.Add(relays);
        Filters.Add(filter);
        Waits.Add(maxWait);
        if (OnQuery is not null)
            return OnQuery(relays, filter, cancellationToken);
        List<NostrEvent> found = [];
        foreach (var value in Events)
        {
            if (filter.Matches(value))
                found.Add(value);
        }
        return ValueTask.FromResult<IReadOnlyList<NostrEvent>>(
            filter.Limit is { } limit && found.Count > limit
                ? [.. found.OrderByDescending(static value => value.CreatedAt).Take(limit)]
                : found
        );
    }

    public async ValueTask<IReadOnlyList<PublishAck>> PublishAsync(
        IReadOnlyList<string> relays,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        Published.Add(relays);
        Confirms.Add(confirm);
        if (PublishFault?.Invoke() is { } fault)
            throw fault;
        List<PublishAck> acks = [];
        foreach (var relay in relays)
        {
            var ack = await Ack(relay, value);
            acks.Add(ack);
            if (!ack.Accepted)
                continue;
            Events.Add(value);
            if (Deaf)
                continue;
            foreach (var listener in _listeners.ToArray())
            {
                if (listener.Filter.Matches(value))
                    listener.OnEvent(value);
            }
        }
        return acks;
    }

    public void Close(IReadOnlyList<string> relays) => Closed.Add(relays);

    public void Deliver(NostrEvent value)
    {
        foreach (var listener in _listeners.ToArray())
        {
            if (listener.Filter.Matches(value))
                listener.OnEvent(value);
        }
    }

    public void DeliverUnfiltered(NostrEvent value)
    {
        foreach (var listener in _listeners.ToArray())
            listener.OnEvent(value);
    }

    private sealed record Listener(RelayFilter Filter, Action<NostrEvent> OnEvent);

    private sealed class Handle(FakePool pool, Listener listener) : IRelaySubscription
    {
        public void Close()
        {
            if (pool._listeners.Remove(listener))
                pool.SubscriptionCloses++;
        }
    }
}
