using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

internal sealed class EventSink(Action<NostrEvent> onEvent, int knownLimit)
{
    private readonly Lock _gate = new();
    private readonly BoundedIdSet _known = new(knownLimit);

    public bool Has(string id)
    {
        lock (_gate)
            return _known.Contains(id);
    }

    public void Emit(NostrEvent value)
    {
        lock (_gate)
        {
            if (!_known.Add(value.Id!))
                return;
        }
        onEvent(value);
    }
}
