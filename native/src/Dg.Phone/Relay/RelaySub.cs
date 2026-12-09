namespace Dg.Phone.Relay;

internal sealed class RelaySub(
    string id,
    RelayFilter filter,
    EventSink? sink,
    Action? onEose,
    Action<string>? onClosed
)
{
    private int _eosed;
    private int _closed;

    public string Id { get; } = id;

    public RelayFilter Filter { get; } = filter;

    public EventSink? Sink { get; } = sink;

    public long? LastEmitted { get; set; }

    public bool IsPing => Id.StartsWith(RelayConnection.PingLabel, StringComparison.Ordinal);

    public void ResetEose() => Volatile.Write(ref _eosed, 0);

    public void ReceivedEose()
    {
        if (Interlocked.Exchange(ref _eosed, 1) == 0)
            onEose?.Invoke();
    }

    public void NotifyClosed(string reason)
    {
        if (Interlocked.Exchange(ref _closed, 1) == 0)
            onClosed?.Invoke(reason);
    }
}
