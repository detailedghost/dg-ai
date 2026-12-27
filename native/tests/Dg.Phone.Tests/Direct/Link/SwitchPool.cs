using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Tests.Direct.Link;

/// <summary>One relay that several listeners share. Each event goes to each matching subscription.</summary>
internal sealed class SwitchPool : IRelayPool
{
    private readonly Lock _gate = new();
    private readonly List<Subscription> _subscriptions = [];
    private readonly List<NostrEvent> _events = [];

    public Func<NostrEvent, bool> Drops { get; set; } = static _ => false;

    public Func<PublishAck>? Refuses { get; set; }

    /// <summary>The relays that wait before they take an event.</summary>
    public Dictionary<string, Task> Slow { get; set; } = [];

    public int Waiting;

    public IReadOnlyList<NostrEvent> Events
    {
        get
        {
            lock (_gate)
                return [.. _events];
        }
    }

    /// <summary>The relays that the last publish named.</summary>
    public IReadOnlyList<string> LastRelays { get; private set; } = [];

    public int Subscribers(string pub)
    {
        lock (_gate)
            return _subscriptions.Count(sub => sub.Filter.PTags?.Contains(pub) == true);
    }

    public IRelaySubscription Subscribe(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        Action<NostrEvent> onEvent
    )
    {
        var subscription = new Subscription(this, filter, onEvent);
        lock (_gate)
            _subscriptions.Add(subscription);
        return subscription;
    }

    public ValueTask<IReadOnlyList<NostrEvent>> QueryAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    ) => ValueTask.FromResult<IReadOnlyList<NostrEvent>>([.. Events.Where(filter.Matches)]);

    public async ValueTask<IReadOnlyList<PublishAck>> PublishAsync(
        IReadOnlyList<string> relays,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        if (Refuses is { } refuse)
            return [.. relays.Select(_ => refuse())];
        foreach (var relay in relays)
        {
            if (!Slow.TryGetValue(relay, out var ready))
                continue;
            Interlocked.Increment(ref Waiting);
            await ready.WaitAsync(cancellationToken);
        }
        LastRelays = relays;
        Push(value);
        return [.. relays.Select(static _ => new PublishAck(true))];
    }

    public void Push(NostrEvent value)
    {
        Subscription[] targets;
        lock (_gate)
        {
            _events.Add(value);
            targets = [.. _subscriptions];
        }
        if (Drops(value))
            return;
        foreach (var target in targets)
        {
            if (target.Filter.Matches(value))
                target.OnEvent(value);
        }
    }

    public void Close(IReadOnlyList<string> relays) { }

    private sealed record Subscription(
        SwitchPool Owner,
        RelayFilter Filter,
        Action<NostrEvent> OnEvent
    ) : IRelaySubscription
    {
        public void Close()
        {
            lock (Owner._gate)
                Owner._subscriptions.RemoveAll(sub => ReferenceEquals(sub, this));
        }
    }
}
