using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Tests.Relay;

namespace Dg.Phone.Tests.Send;

internal sealed record RelayPlan(long AtMs, string Result);

internal sealed class ScriptedPool(TimeProvider time) : IRelayPool
{
    private int _started;

    public Dictionary<string, RelayPlan> Plans { get; } = new(StringComparer.Ordinal);

    public HashSet<string> HasEvent { get; } = new(StringComparer.Ordinal);

    public List<NostrEvent> Events { get; } = [];

    public ConcurrentLog<IReadOnlyList<string>> Queries { get; } = [];

    public ConcurrentLog<RelayFilter> Filters { get; } = [];

    public ConcurrentLog<(string Relay, string Id)> Published { get; } = [];

    public ConcurrentLog<string> Settled { get; } = [];

    public bool ReturnNoAcks { get; set; }

    public Func<string, bool>? Accepts { get; set; }

    public string? QueryMode { get; set; }

    public Action? OnQuery { get; set; }

    public int Started => Volatile.Read(ref _started);

    public IRelaySubscription Subscribe(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        Action<NostrEvent> onEvent
    ) => throw new NotSupportedException();

    public async ValueTask<IReadOnlyList<NostrEvent>> QueryAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    )
    {
        Queries.Add(relays);
        Filters.Add(filter);
        OnQuery?.Invoke();
        if (QueryMode == "hang")
            await Task.Delay(Timeout.InfiniteTimeSpan, cancellationToken);
        if (QueryMode == "throw")
            throw new InvalidOperationException("relay exploded");
        if (filter.Ids is { } ids)
            return HasEvent.Contains(relays[0])
                ? [new NostrEvent
                    {
                        Id = ids[0],
                        Pubkey = new string('0', 64),
                        CreatedAt = 0,
                        Kind = 1059,
                        Tags = [],
                        Content = "",
                    }]
                : [];
        return [.. Events.Where(filter.Matches)];
    }

    public async ValueTask<RelayAnswer> QueryAnsweredAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    ) => new(await QueryAsync(relays, filter, maxWait, cancellationToken), QueryMode != "partial");

    public async ValueTask<IReadOnlyList<PublishAck>> PublishAsync(
        IReadOnlyList<string> relays,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        if (ReturnNoAcks)
            return [];
        var acks = new Task<PublishAck>[relays.Count];
        for (var i = 0; i < acks.Length; i++)
            acks[i] = AckAsync(relays[i], value.Id!, confirm, cancellationToken);
        return await Task.WhenAll(acks);
    }

    public void Close(IReadOnlyList<string> relays) { }

    private async Task<PublishAck> AckAsync(
        string relay,
        string id,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        Published.Add((relay, id));
        var plan = Plans.GetValueOrDefault(relay)
            ?? new RelayPlan(0, Accepts is null || Accepts(relay) ? "ok" : $"{relay} refused");
        var hang = plan.Result == "hang" || TimeSpan.FromMilliseconds(plan.AtMs) >= confirm;
        var wait = hang ? confirm : TimeSpan.FromMilliseconds(plan.AtMs);
        if (wait > TimeSpan.Zero)
        {
            var delay = Task.Delay(wait, time, cancellationToken);
            Interlocked.Increment(ref _started);
            await delay;
        }
        else
            Interlocked.Increment(ref _started);
        Settled.Add(relay);
        if (hang)
            return new PublishAck(false, "publish timed out");
        return plan.Result == "ok" ? new PublishAck(true) : new PublishAck(false, plan.Result);
    }
}
