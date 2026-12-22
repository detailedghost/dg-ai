using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

/// <summary>Ids of stored wraps. Share one instance between links, so a new link does not forget them.</summary>
internal sealed class LinkSeen
{
    private readonly Lock _gate = new();
    private readonly BoundedIdSet _ids = new(Seen.IdLimit);

    public void Add(string id)
    {
        lock (_gate)
            _ids.Add(id);
    }

    public PublishAck Admit(string id, Func<PublishAck> admit)
    {
        ArgumentNullException.ThrowIfNull(admit);
        lock (_gate)
        {
            if (_ids.Contains(id))
                return new PublishAck(true);
            var ack = admit();
            if (ack.Accepted)
                _ids.Add(id);
            return ack;
        }
    }
}
