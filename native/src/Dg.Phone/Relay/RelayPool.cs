using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public sealed class RelayPool(TimeProvider time, Func<double>? random = null)
    : IRelayPool,
        IAsyncDisposable
{
    private readonly Lock _gate = new();
    private readonly Dictionary<string, RelayConnection> _connections = new(StringComparer.Ordinal);
    private readonly List<Task> _sends = [];
    private readonly Func<double> _random = random ?? Random.Shared.NextDouble;
    private bool _disposed;

    internal int Connections
    {
        get
        {
            lock (_gate)
                return _connections.Count;
        }
    }

    public IRelaySubscription Subscribe(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        Action<NostrEvent> onEvent
    )
    {
        ArgumentNullException.ThrowIfNull(relays);
        ArgumentNullException.ThrowIfNull(filter);
        ArgumentNullException.ThrowIfNull(onEvent);
        var group = new SubscriptionGroup();
        var sink = new EventSink(onEvent, Seen.IdLimit);
        foreach (var key in UniqueKeys(relays))
        {
            for (var attempt = 0; attempt < 2; attempt++)
            {
                var connection = Connection(key);
                if (connection is null)
                    break;
                var sub = connection.Subscribe(filter, sink, null, null, dialIfClosed: true);
                if (sub is null)
                    continue;
                group.Add(connection, sub);
                break;
            }
        }
        return group;
    }

    public async ValueTask<IReadOnlyList<NostrEvent>> QueryAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    ) => (await CollectAsync(relays, filter, maxWait, dialCounts: false, cancellationToken)).Events;

    public ValueTask<RelayAnswer> QueryAnsweredAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        CancellationToken cancellationToken
    ) => CollectAsync(relays, filter, maxWait, dialCounts: true, cancellationToken);

    private async ValueTask<RelayAnswer> CollectAsync(
        IReadOnlyList<string> relays,
        RelayFilter filter,
        TimeSpan maxWait,
        bool dialCounts,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(relays);
        ArgumentNullException.ThrowIfNull(filter);
        List<NostrEvent> found = [];
        var sink = new EventSink(
            value =>
            {
                lock (found)
                    found.Add(value);
            },
            int.MaxValue
        );
        List<Task<bool>> queries = [];
        foreach (var key in UniqueKeys(relays))
            queries.Add(QueryRelayAsync(key, filter, sink, maxWait, dialCounts, cancellationToken));
        var ended = await Task.WhenAll(queries);
        var complete =
            relays.All(static relay => RelayUrl.Normalize(relay) is not null)
            && Array.TrueForAll(ended, static answered => answered);
        lock (found)
            return new RelayAnswer([.. found], complete);
    }

    public async ValueTask<IReadOnlyList<PublishAck>> PublishAsync(
        IReadOnlyList<string> relays,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(relays);
        ArgumentNullException.ThrowIfNull(value);
        var acks = new Task<PublishAck>[relays.Count];
        HashSet<string> seen = new(StringComparer.Ordinal);
        for (var i = 0; i < acks.Length; i++)
        {
            var relay = relays[i];
            if (RelayUrl.Normalize(relay) is not { } key)
                acks[i] = Task.FromResult(new PublishAck(false, $"Invalid URL: {relay}"));
            else if (!seen.Add(key))
                acks[i] = Task.FromResult(new PublishAck(false, "duplicate url"));
            else
                acks[i] = PublishRelayAsync(key, value, confirm, cancellationToken);
        }
        return await Task.WhenAll(acks);
    }

    public async ValueTask FlushAsync(TimeSpan limit)
    {
        Task[] sends;
        lock (_gate)
            sends = [.. _sends];
        try
        {
            await Task.WhenAll(sends).WaitAsync(limit, time);
        }
        catch (TimeoutException) { }
    }

    public void Close(IReadOnlyList<string> relays)
    {
        ArgumentNullException.ThrowIfNull(relays);
        foreach (var key in UniqueKeys(relays))
        {
            RelayConnection? connection;
            lock (_gate)
                _connections.TryGetValue(key, out connection);
            connection?.Shutdown("relay connection closed by us");
        }
    }

    public async ValueTask DisposeAsync()
    {
        RelayConnection[] all;
        lock (_gate)
        {
            _disposed = true;
            all = [.. _connections.Values];
            _connections.Clear();
        }
        foreach (var connection in all)
            connection.Shutdown("relay connection closed by us");
        foreach (var connection in all)
            await connection.WhenIdleAsync();
    }

    private static List<string> UniqueKeys(IReadOnlyList<string> relays)
    {
        List<string> keys = [];
        HashSet<string> seen = new(StringComparer.Ordinal);
        foreach (var relay in relays)
        {
            if (RelayUrl.Normalize(relay) is { } key && seen.Add(key))
                keys.Add(key);
        }
        return keys;
    }

    private RelayConnection? Connection(string key)
    {
        lock (_gate)
        {
            if (_disposed)
                return null;
            if (_connections.TryGetValue(key, out var existing) && !existing.IsDead)
                return existing;
            var created = new RelayConnection(key, time, Ended, _random);
            _connections[key] = created;
            return created;
        }
    }

    private void Ended(RelayConnection connection)
    {
        lock (_gate)
        {
            if (
                _connections.TryGetValue(connection.Key, out var current)
                && ReferenceEquals(current, connection)
            )
                _connections.Remove(connection.Key);
        }
    }

    private async ValueTask<(RelayConnection? Connection, string? Failure)> OpenAsync(
        string key,
        TimeSpan timeout,
        CancellationToken cancellationToken
    )
    {
        string? failure = RelayConnection.Closed;
        for (var attempt = 0; attempt < 2; attempt++)
        {
            var connection = Connection(key);
            if (connection is null)
                return (null, "relay pool closed");
            failure = await connection.EnsureOpenAsync(timeout, cancellationToken);
            if (failure is null)
                return (connection, null);
            if (failure != RelayConnection.Closed)
                break;
        }
        return (null, failure);
    }

    private async Task<bool> QueryRelayAsync(
        string key,
        RelayFilter filter,
        EventSink sink,
        TimeSpan maxWait,
        bool dialCounts,
        CancellationToken cancellationToken
    )
    {
        var started = time.GetTimestamp();
        var opening = OpenAsync(key, RelayTimings.DialTimeoutFor(maxWait), cancellationToken).AsTask();
        RelayConnection? connection;
        try
        {
            (connection, _) = await opening.WaitAsync(
                dialCounts ? maxWait : Timeout.InfiniteTimeSpan,
                time,
                cancellationToken
            );
        }
        catch (TimeoutException)
        {
            return false;
        }
        if (connection is null)
            return false;
        if (dialCounts)
            maxWait -= time.GetElapsedTime(started);
        if (maxWait <= TimeSpan.Zero)
            return false;
        var answered = false;
        var finished = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var sub = connection.Subscribe(
            filter,
            sink,
            () =>
            {
                answered = true;
                finished.TrySetResult();
            },
            _ => finished.TrySetResult(),
            dialIfClosed: false
        );
        if (sub is null)
            return false;
        try
        {
            await finished.Task.WaitAsync(maxWait, time, cancellationToken);
        }
        catch (TimeoutException) { }
        finally
        {
            connection.CloseSub(sub);
        }
        return answered;
    }

    private async Task<PublishAck> PublishRelayAsync(
        string key,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        var sent = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        lock (_gate)
        {
            _sends.RemoveAll(static send => send.IsCompleted);
            _sends.Add(sent.Task);
        }
        RelayConnection? connection = null;
        string? failure;
        try
        {
            (connection, failure) = await OpenAsync(key, RelayTimings.Connect, cancellationToken);
        }
        finally
        {
            if (connection is null)
                sent.TrySetResult();
        }
        return connection is null
            ? new PublishAck(false, $"connection failure: {failure}")
            : await connection.PublishAsync(value, confirm, sent, cancellationToken);
    }
}
