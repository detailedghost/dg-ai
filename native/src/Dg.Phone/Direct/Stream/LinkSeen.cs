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

    public void AddStored(IReadOnlyList<string> ids)
    {
        lock (_gate)
        {
            foreach (var id in ids)
                Record(id, LiveVerdict.Admitted);
        }
    }

    public bool IsAdmitted(string id)
    {
        lock (_gate)
            return _admitted.Contains(id);
    }

    private static bool IsHandled(LiveVerdict verdict) =>
        verdict is LiveVerdict.Known or LiveVerdict.Admitted;

    private LiveVerdict Record(string id, LiveVerdict verdict)
    {
        if (IsHandled(verdict))
            _ids.Add(id);
        if (verdict == LiveVerdict.Admitted)
            _admitted.Add(id);
        return verdict;
    }
}
