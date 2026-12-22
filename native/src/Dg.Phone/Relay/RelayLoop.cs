using Dg.Core.Output;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Relay;

public sealed partial class RelayLoop : IAsyncDisposable
{
    private static readonly TimeSpan QueryWait = TimeSpan.FromSeconds(8);

    private readonly Lock _gate = new();
    private readonly RelayLoopOptions _options;
    private readonly GiftWrapper _wrapper;
    private readonly Action<string> _log;
    private readonly BoundedIdSet _delivered = new(Seen.IdLimit);
    private readonly CancellationTokenSource _stop = new();
    private IReadOnlyList<KeyEntry> _keys;
    private IReadOnlyList<string> _relays;
    private IRelaySubscription? _sub;
    private Seen _seen;
    private bool _fetched;
    private bool _stopped;
    private bool _busy;
    private int _probeCursor;
    private int _fetchesInFlight;
    private bool _cursorHeld;

    public RelayLoop(RelayLoopOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _options = options;
        _wrapper = new GiftWrapper(options.Time);
        _log = options.Log ?? WriteStderr;
        _keys = options.Keys;
        _relays = options.Relays;
        _seen = new Seen(PhoneStore.ReadCursor(options.Db), []);
    }

    public IReadOnlyList<KeyEntry> Keys
    {
        get
        {
            lock (_gate)
                return _keys;
        }
    }

    public IReadOnlyList<string> Relays
    {
        get
        {
            lock (_gate)
                return _relays;
        }
    }

    public Seen Seen
    {
        get
        {
            lock (_gate)
                return _seen;
        }
    }

    public async ValueTask FetchAsync(
        IReadOnlyList<string> relays,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(relays);
        FetchStart begin;
        lock (_gate)
            begin = BeginFetch();
        await FinishFetchAsync(begin, relays, cancellationToken);
    }

    private FetchStart BeginFetch()
    {
        var begin = new FetchStart(
            _seen,
            Now(),
            _options.Pipeline.BeginCatchUp(),
            PubsOf(_keys)
        );
        _fetchesInFlight++;
        return begin;
    }

    private async ValueTask FinishFetchAsync(
        FetchStart begin,
        IReadOnlyList<string> relays,
        CancellationToken cancellationToken
    )
    {
        var succeeded = false;
        try
        {
            using var linked = CancellationTokenSource.CreateLinkedTokenSource(
                cancellationToken,
                _stop.Token
            );
            var events = await _options.Pool.QueryAsync(
                relays,
                InboxFilters.CatchUp(begin.Pubs, begin.Start.Cursor, begin.StartedAt),
                QueryWait,
                linked.Token
            );
            lock (_gate)
            {
                if (_stopped)
                {
                    succeeded = true;
                    return;
                }
                List<string> skipped = [];
                var opened = Open(events, _seen.Ids, skipped);
                List<string> remembered =
                [
                    .. begin.Session.Apply(opened, _keys, begin.StartedAt).Remembered,
                    .. skipped,
                ];
                var caught = begin.Start.Remember(begin.StartedAt, remembered);
                _seen =
                    _fetched || !ReferenceEquals(_seen, begin.Start)
                        ? Seen.Merge(caught, _seen)
                        : caught;
                _fetched = true;
                _cursorHeld = false;
                PhoneStore.WriteCursor(_options.Db, _seen.Cursor);
                succeeded = true;
            }
        }
        finally
        {
            lock (_gate)
            {
                _fetchesInFlight--;
                if (!succeeded)
                {
                    _cursorHeld = true;
                    _seen = _seen with { Cursor = Math.Min(begin.Start.Cursor, _seen.Cursor) };
                }
            }
        }
    }

    public void Open()
    {
        lock (_gate)
            OpenSubscription();
    }

    public async ValueTask CatchUpAsync(
        IReadOnlyList<string> relays,
        CancellationToken cancellationToken
    )
    {
        await FetchAsync(relays, cancellationToken);
        ReopenSubscription();
    }

    private void ReopenSubscription()
    {
        lock (_gate)
        {
            if (_stopped)
                return;
            _sub?.Close();
            OpenSubscription();
        }
    }

    public void Rekey(IReadOnlyList<KeyEntry> keys)
    {
        ArgumentNullException.ThrowIfNull(keys);
        lock (_gate)
        {
            _sub?.Close();
            _sub = null;
            if (_stopped)
                return;
            _keys = keys;
            OpenSubscription();
        }
    }

    public async ValueTask<bool> TrySwitchRelaysAsync(
        IReadOnlyList<string> wanted,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(wanted);
        await FetchAsync(wanted, cancellationToken);
        List<string> dropped = [];
        lock (_gate)
        {
            if (_stopped)
                return false;
            foreach (var relay in _relays)
            {
                if (!RelayLists.Contains(wanted, relay))
                    dropped.Add(relay);
            }
            _relays = wanted;
            _sub?.Close();
            _sub = null;
        }
        _options.Pool.Close(dropped);
        lock (_gate)
        {
            if (_stopped)
                return false;
            OpenSubscription();
        }
        return true;
    }

    public async ValueTask<bool> RunExclusiveAsync(
        Func<CancellationToken, ValueTask> work,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(work);
        lock (_gate)
        {
            if (_stopped || _busy)
                return false;
            _busy = true;
        }
        try
        {
            await work(cancellationToken);
            return true;
        }
        finally
        {
            lock (_gate)
                _busy = false;
        }
    }

    public async ValueTask DisposeAsync()
    {
        lock (_gate)
        {
            if (_stopped)
                return;
            _stopped = true;
            _sub?.Close();
            _sub = null;
        }
        await _stop.CancelAsync();
        _options.Pool.Close(_relays);
    }

    private static void WriteStderr(string line) => OutputWriter.Err.WriteLine(line);

    private long Now() => _options.Time.GetUtcNow().ToUnixTimeSeconds();

    private static List<string> PubsOf(IReadOnlyList<KeyEntry> keys)
    {
        List<string> pubs = new(keys.Count);
        foreach (var key in keys)
            pubs.Add(key.Pub);
        return pubs;
    }

    private void OpenSubscription()
    {
        if (_stopped)
            return;
        var live = new LiveState(_seen);
        _sub = _options.Pool.Subscribe(
            _relays,
            InboxFilters.Live(PubsOf(_keys), _seen.Cursor, Now()),
            wrap => OnLive(live, wrap)
        );
    }

    private void OnLive(LiveState live, NostrEvent wrap)
    {
        lock (_gate)
        {
            if (_stopped || wrap.Id is not { } id)
                return;
            _delivered.Add(id);
            if (live.Known.Contains(id) || live.Strangers.Contains(id))
                return;
            var now = Now();
            switch (_options.Pipeline.AdmitLive(wrap, _keys, now))
            {
                case LiveVerdict.Known:
                    live.Known.Add(id);
                    break;
                case LiveVerdict.Stranger:
                    live.Strangers.Add(id);
                    break;
                case LiveVerdict.Admitted:
                case LiveVerdict.Rejected:
                    live.Known.Add(id);
                    _seen = _seen.Remember(_cursorHeld ? _seen.Cursor : now, [id]);
                    if (_fetchesInFlight == 0)
                        PhoneStore.WriteCursor(_options.Db, _seen.Cursor);
                    break;
            }
        }
    }

    private List<OpenedWrap> Open(
        IReadOnlyList<NostrEvent> events,
        IReadOnlyList<string> knownIds,
        List<string> skipped
    )
    {
        HashSet<string> known = new(knownIds, StringComparer.Ordinal);
        List<(long At, int Order, OpenedWrap Item)> opened = [];
        foreach (var wrap in events)
        {
            if (wrap.Id is null || !known.Add(wrap.Id))
                continue;
            var result = Nip59.Unwrap(wrap, _keys);
            if (result.Rejection != UnwrapRejection.None)
                continue;
            if (SelfProbe.Matches(result.Rumor!, _keys))
            {
                skipped.Add(wrap.Id);
                continue;
            }
            opened.Add(
                (
                    result.Rumor!.CreatedAt,
                    opened.Count,
                    new OpenedWrap(wrap, result.Rumor, result.Key!)
                )
            );
        }
        opened.Sort(
            static (left, right) =>
                left.At != right.At
                    ? left.At.CompareTo(right.At)
                    : left.Order.CompareTo(right.Order)
        );
        List<OpenedWrap> ordered = new(opened.Count);
        foreach (var entry in opened)
            ordered.Add(entry.Item);
        return ordered;
    }

    private readonly record struct FetchStart(
        Seen Start,
        long StartedAt,
        ICatchUpSession Session,
        IReadOnlyList<string> Pubs
    );

    private sealed class LiveState(Seen seen)
    {
        public BoundedIdSet Known { get; } = new(Seen.IdLimit, seen.Ids);

        public BoundedIdSet Strangers { get; } = new(Seen.IdLimit);
    }
}
