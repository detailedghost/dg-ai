namespace Dg.Phone.Relay;

public sealed partial class RelayLoop
{
    private const int PageTries = 3;

    private CatchUpBacklog? _backlog;

    public bool HasBacklog
    {
        get
        {
            lock (_gate)
                return _backlog is not null;
        }
    }

    /// <summary>Reads the next older page of a catch-up that did not fit in one query.</summary>
    public async ValueTask FetchBacklogAsync(CancellationToken cancellationToken)
    {
        FetchStart begin;
        IReadOnlyList<string> relays;
        lock (_gate)
        {
            if (_stopped || _backlog is not { } backlog)
                return;
            relays = backlog.Relays;
            begin = BeginFetch(backlog.Page);
        }
        await FinishFetchAsync(begin, relays, cancellationToken);
    }

    private CatchUpBacklog? After(FetchStart begin, IReadOnlyList<string> relays, RelayAnswer answer, bool addedContact)
    {
        var page = begin.Page;
        if (page is not null && addedContact)
            return new CatchUpBacklog(relays, null);
        if (page is not null && !answer.Complete && answer.IsSilent && answer.Events.Count == 0)
            return new CatchUpBacklog(relays, page);
        if (page is not null && !answer.Complete && page.Tries + 1 < PageTries)
            return new CatchUpBacklog(relays, page with { Tries = page.Tries + 1 });
        if (answer.Events.Count < InboxFilters.CatchUpLimit)
            return null;
        var oldest = long.MaxValue;
        foreach (var wrap in answer.Events)
            oldest = Math.Min(oldest, wrap.CreatedAt);
        if (oldest == page?.Until)
        {
            _log($"phone: {InboxFilters.CatchUpLimit} messages share one second; catch-up continues before it");
            oldest--;
        }
        return new CatchUpBacklog(relays, new CatchUpPage(begin.ReadSince, oldest));
    }
}
