using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

/// <summary>Ids of handled wraps. Share one instance between links, so a new link does not forget them.</summary>
internal sealed class LinkSeen
{
    private readonly Lock _gate = new();
    private readonly BoundedIdSet _known = new(Seen.IdLimit);
    private readonly BoundedIdSet _linked = new(Seen.IdLimit);
    private readonly BoundedIdSet _admitted = new(Seen.IdLimit);

    /// <summary>The link path. It judges no handled wrap again, and it accepts a stored one only while the row is kept.</summary>
    public PublishAck Admit(string id, Func<LiveVerdict> admit, Func<bool> isKept)
    {
        ArgumentNullException.ThrowIfNull(admit);
        ArgumentNullException.ThrowIfNull(isKept);
        lock (_gate)
        {
            var isAccepted = _admitted.Contains(id)
                ? isKept()
                : _known.Contains(id) || _linked.Contains(id) || IsHandled(Record(id, admit()));
            if (_known.Contains(id))
                _linked.Add(id);
            return isAccepted
                ? new PublishAck(true)
                : new PublishAck(false, "blocked: not admitted");
        }
    }

    /// <summary>The relay path. It skips stored messages and the controls of a link, and it judges each other wrap again.</summary>
    public LiveVerdict AdmitRelayed(string id, Func<LiveVerdict> admit)
    {
        ArgumentNullException.ThrowIfNull(admit);
        lock (_gate)
            return _admitted.Contains(id) ? LiveVerdict.Admitted
                : _linked.Contains(id) ? LiveVerdict.Known
                : Record(id, admit());
    }

    /// <summary>Relay catch-up. It holds the lock while it stores, so a link cannot admit the same wrap.</summary>
    public CaughtUp AdmitCaught(
        IReadOnlyList<OpenedWrap> batch,
        Func<IReadOnlyList<OpenedWrap>, CaughtUp> admit
    )
    {
        ArgumentNullException.ThrowIfNull(batch);
        ArgumentNullException.ThrowIfNull(admit);
        lock (_gate)
        {
            List<OpenedWrap> rest = [];
            List<string> handled = [];
            foreach (var item in batch)
            {
                if (item.Wrap.Id is { } id && (_admitted.Contains(id) || _linked.Contains(id)))
                    handled.Add(id);
                else
                    rest.Add(item);
            }
            var caught = admit(rest);
            foreach (var id in caught.Stored)
                Record(id, LiveVerdict.Admitted);
            foreach (var id in caught.Controls)
                Record(id, LiveVerdict.Known);
            return caught with { Remembered = [.. handled, .. caught.Remembered] };
        }
    }

    private static bool IsHandled(LiveVerdict verdict) =>
        verdict is LiveVerdict.Known or LiveVerdict.Held or LiveVerdict.Admitted;

    private LiveVerdict Record(string id, LiveVerdict verdict)
    {
        if (verdict == LiveVerdict.Known)
            _known.Add(id);
        if (verdict == LiveVerdict.Admitted)
            _admitted.Add(id);
        return verdict;
    }
}
