using Dg.Phone.Relay;

namespace Dg.Phone.Direct;

/// <summary>Ids of handled wraps. Share one instance between links, so a new link does not forget them.</summary>
internal sealed class LinkSeen
{
    private readonly Lock _gate = new();
    private readonly BoundedIdSet _ids = new(Seen.IdLimit);
    private readonly BoundedIdSet _admitted = new(Seen.IdLimit);

    /// <summary>The link path. It skips each wrap that any path handled.</summary>
    public PublishAck Admit(string id, Func<LiveVerdict> admit)
    {
        ArgumentNullException.ThrowIfNull(admit);
        lock (_gate)
        {
            return _ids.Contains(id) || IsHandled(Record(id, admit()))
                ? new PublishAck(true)
                : new PublishAck(false, "blocked: not admitted");
        }
    }

    /// <summary>The relay path. It skips stored messages only, because a held wrap can be judged again.</summary>
    public LiveVerdict AdmitRelayed(string id, Func<LiveVerdict> admit)
    {
        ArgumentNullException.ThrowIfNull(admit);
        lock (_gate)
            return _admitted.Contains(id) ? LiveVerdict.Admitted : Record(id, admit());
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
                if (item.Wrap.Id is { } id && _admitted.Contains(id))
                    handled.Add(id);
                else
                    rest.Add(item);
            }
            var caught = admit(rest);
            foreach (var id in caught.Stored)
                Record(id, LiveVerdict.Admitted);
            return caught with { Remembered = [.. handled, .. caught.Remembered] };
        }
    }

    private static bool IsHandled(LiveVerdict verdict) =>
        verdict is LiveVerdict.Known or LiveVerdict.Held or LiveVerdict.Admitted;

    private LiveVerdict Record(string id, LiveVerdict verdict)
    {
        if (IsHandled(verdict) && verdict != LiveVerdict.Held)
            _ids.Add(id);
        if (verdict == LiveVerdict.Admitted)
            _admitted.Add(id);
        return verdict;
    }
}
