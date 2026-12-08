namespace Dg.Phone.Relay;

internal sealed class SubscriptionGroup : IRelaySubscription
{
    private readonly List<(RelayConnection Connection, RelaySub Sub)> _members = [];

    public void Add(RelayConnection connection, RelaySub sub)
    {
        lock (_members)
            _members.Add((connection, sub));
    }

    public void Close()
    {
        (RelayConnection Connection, RelaySub Sub)[] members;
        lock (_members)
            members = [.. _members];
        foreach (var (connection, sub) in members)
            connection.CloseSub(sub);
    }
}
