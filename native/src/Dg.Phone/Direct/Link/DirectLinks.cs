using System.Security.Cryptography;
using System.Threading.Channels;
using Dg.Phone.Direct.Offer;
using Dg.Phone.Direct.OptIn;
using Dg.Phone.Local;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Direct.Link;

internal sealed record DirectLinksOptions
{
    public required PhoneDb Db { get; init; }
    public required IRelayPool Pool { get; init; }
    public required Func<IInboxPipeline> Pipeline { get; init; }
    public required Func<IReadOnlyList<KeyEntry>> Keys { get; init; }
    public required ILinkNetwork Network { get; init; }
    public required long ConfirmMs { get; init; }
    public required TimeProvider Time { get; init; }
    public required Action<string> Log { get; init; }
}

internal readonly record struct LinkChange(string Npub, LinkPhase Phase);

/// <summary>Owns the direct links of the listener. One reader runs each state change in order.</summary>
internal sealed class DirectLinks : IDirectOffers, IAsyncDisposable
{
    public const int MaxLinks = 8;
    public const int MaxOffers = 16;

    private const int SidBytes = 16;

    internal static readonly TimeSpan RetryBase = TimeSpan.FromSeconds(10);
    internal static readonly TimeSpan RetryCap = TimeSpan.FromMinutes(5);
    private static readonly long StableSeconds = 60;

    private static readonly long OfferSeconds = (long)LinkAttempt.OfferLife.TotalSeconds;

    private readonly DirectLinksOptions _o;
    private readonly GiftWrapper _wrapper;
    private readonly HandshakeGate _handshakes = new(HandshakeGate.Total);
    private readonly LinkSeen _seen = new();
    private readonly InboundOfferRate _inbound = new();
    private readonly InboundOfferRate _inboundAnswers = new();
    private readonly InboundOfferRate _inboundCloses = new();
    private readonly BackgroundWork _work = new();
    private readonly CancellationTokenSource _stop = new();
    private readonly Lock _gate = new();
    private readonly Lock _refresh = new();
    private readonly Dictionary<string, Entry> _entries = new(StringComparer.Ordinal);
    private readonly HashSet<string> _offered = new(StringComparer.Ordinal);
    private readonly Channel<Action> _steps = Channel.CreateUnbounded<Action>(
        new UnboundedChannelOptions { SingleReader = true }
    );
    private readonly Dictionary<string, long> _optedInAt = new(StringComparer.Ordinal);
    private readonly Task _loop;
    private IReadOnlySet<string> _optedIn;
    private long? _epoch;
    private bool _isReadFailing;
    private volatile bool _applied;

    public DirectLinks(DirectLinksOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _o = options;
        _wrapper = new GiftWrapper(options.Time);
        _optedIn = OptedInAtStart(options);
        NoteOptIns(_optedIn);
        _loop = Task.Run(RunAsync);
    }

    /// <summary>Raised in order for live, reset and closed. A handler must not block.</summary>
    public event Action<LinkChange>? Changed;

    /// <summary>Windows has no direct link for now and keeps relay delivery.</summary>
    public static bool IsSupported => !OperatingSystem.IsWindows();

    /// <summary>Reads the opt-in list and the admission epoch, then offers or closes to match.</summary>
    public void Refresh()
    {
        lock (_refresh)
            RefreshOnce();
    }

    private void RefreshOnce()
    {
        IReadOnlySet<string> optedIn;
        bool isAdmissionChanged;
        try
        {
            optedIn = DirectOptIn.Read(_o.Db);
            var epoch = PhoneStore.ReadAdmissionEpoch(_o.Db);
            isAdmissionChanged = epoch != _epoch;
            _epoch = epoch;
            _isReadFailing = false;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            if (!_isReadFailing)
                _o.Log($"phone: the direct link list was not read: {e.GetType().Name}");
            _isReadFailing = true;
            return;
        }
        Volatile.Write(ref _optedIn, optedIn);
        _applied = true;
        Post(() => Apply(optedIn, isAdmissionChanged));
    }

    /// <summary>Sends an offer to an opted-in machine that has no link.</summary>
    public void Offer(string npub)
    {
        if (_applied && IsOptedIn(npub))
            Post(() =>
            {
                if (HoldsValidOffer(npub))
                    return;
                if (_entries.TryGetValue(npub, out var entry))
                    EndMovedOffer(entry);
                if (TryOffer(npub))
                    _offered.Add(npub);
            });
    }

    public void Offered(DirectOffer offer)
    {
        ArgumentNullException.ThrowIfNull(offer);
        var npub = NpubCodec.FromHex(offer.From);
        if (!IsOptedIn(npub))
            return;
        var window = offer.Body.Op switch
        {
            DirectOp.Offer => _inbound,
            DirectOp.Answer => _inboundAnswers,
            _ => _inboundCloses,
        };
        if (!window.TryTake(npub, Now()))
            return;
        Post(() => Receive(npub, offer));
    }

    /// <summary>The wraps that a link or a relay handled, also while nothing is opted in.</summary>
    public LinkSeen Seen => _seen;

    public bool IsLive(string npub) => LiveStack(npub) is not null;

    public Task<PublishAck> SendAsync(
        string npub,
        NostrEvent wrap,
        TimeSpan confirm,
        CancellationToken cancellationToken
    ) =>
        LiveStack(npub) is { } stack
            ? stack.SendAsync(wrap, confirm, cancellationToken)
            : Task.FromResult(new PublishAck(false, LinkStack.Closed));

    public List<LinkState> States()
    {
        lock (_gate)
        {
            List<LinkState> states = [];
            foreach (var (npub, entry) in _entries)
            {
                if (entry.State.Phase != LinkPhase.Idle)
                    states.Add(new LinkState(npub, LinkPhases.Word(entry.State.Phase)));
            }
            return states;
        }
    }

    internal int EntryCount
    {
        get
        {
            lock (_gate)
                return _entries.Count;
        }
    }

    public async ValueTask DisposeAsync()
    {
        await _stop.CancelAsync().ConfigureAwait(false);
        _steps.Writer.TryComplete();
        await _loop.ConfigureAwait(false);
        foreach (var entry in _entries.Values)
        {
            if (entry.Attempt is { } attempt)
                await attempt.DisposeAsync().ConfigureAwait(false);
        }
        await _work.SettleAsync().ConfigureAwait(false);
    }

    private static IReadOnlySet<string> OptedInAtStart(DirectLinksOptions options)
    {
        try
        {
            return DirectOptIn.Read(options.Db);
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            return new HashSet<string>();
        }
    }

    internal bool IsOptedIn(string npub) => Volatile.Read(ref _optedIn).Contains(npub);

    private LinkStack? LiveStack(string npub)
    {
        lock (_gate)
            return
                _entries.TryGetValue(npub, out var entry) && entry.State.Phase == LinkPhase.Live
                ? entry.Attempt?.Stack
                : null;
    }

    private void Post(Action step) => _steps.Writer.TryWrite(step);

    private async Task RunAsync()
    {
        await foreach (var step in _steps.Reader.ReadAllAsync().ConfigureAwait(false))
        {
            if (_stop.IsCancellationRequested)
                return;
            Guarded(step);
        }
    }

    private bool Guarded(Action work)
    {
        try
        {
            work();
            return true;
        }
        catch (Exception e) when (e is not OutOfMemoryException)
        {
            _o.Log($"phone: a direct link step failed: {e.GetType().Name}");
            return false;
        }
    }

    internal static TimeSpan RetryDelay(int failures)
    {
        var doubled = RetryBase * Math.Pow(2, Math.Clamp(failures - 1, 0, 16));
        return doubled < RetryCap ? doubled : RetryCap;
    }

    private void NotePhase(Entry entry, LinkPhase phase)
    {
        switch (phase)
        {
            case LinkPhase.Live:
                entry.LiveAt = Now();
                entry.RetryAt = 0;
                break;
            case LinkPhase.Reset or LinkPhase.Unreachable or LinkPhase.NoAnswer:
                if (phase == LinkPhase.Reset && Now() - entry.LiveAt >= StableSeconds)
                    entry.Failures = 0;
                entry.Failures++;
                entry.RetryAt = Now() + (long)RetryDelay(entry.Failures).TotalSeconds;
                _offered.Remove(entry.Npub);
                break;
        }
    }

    private long OfferedAt(string npub) =>
        _entries.TryGetValue(npub, out var entry) ? entry.OfferedAt : 0;

    private bool IsDue(string npub) =>
        !_entries.TryGetValue(npub, out var entry) || Now() >= entry.RetryAt;

    private void Apply(IReadOnlySet<string> optedIn, bool isAdmissionChanged)
    {
        NoteOptIns(optedIn);
        _offered.IntersectWith(optedIn);
        foreach (var entry in _entries.Values.ToArray())
        {
            var isKeyGone = entry.Peer is { } peer && !HoldsKey(peer.Key);
            if (isKeyGone && entry.Attempt is null)
                entry.Peer = null;
            if (entry.Peer is not null)
                Guarded(() => ReadContact(entry));
            if (!optedIn.Contains(entry.Npub))
            {
                Step(entry, new OptedOut());
                Retire(entry);
                if (Now() < Math.Max(entry.LastExp, entry.State.StaleUntil))
                    continue;
                lock (_gate)
                    _entries.Remove(entry.Npub);
            }
            else if (isKeyGone && entry.Attempt is not null)
            {
                Step(entry, new OptedOut());
                _offered.Remove(entry.Npub);
            }
        }
        if (isAdmissionChanged)
        {
            _offered.RemoveWhere(npub => !HoldsValidOffer(npub));
            foreach (var entry in _entries.Values)
            {
                entry.Failures = 0;
                entry.RetryAt = 0;
            }
        }
        var isFull = IsFull();
        foreach (var npub in optedIn.OrderBy(OfferedAt))
        {
            if (_offered.Contains(npub) || !IsDue(npub) || (isFull && !HoldsRoom(npub)))
                continue;
            if (!TryOffer(npub))
                continue;
            _offered.Add(npub);
            isFull = IsFull();
        }
    }

    private void NoteOptIns(IReadOnlySet<string> optedIn)
    {
        foreach (var npub in _optedInAt.Keys.Except(optedIn).ToArray())
            _optedInAt.Remove(npub);
        foreach (var npub in optedIn)
            _optedInAt.TryAdd(npub, Now());
    }

    /// <summary>The entry stays until its last expiry, because a later offer must expire after each earlier offer and close.</summary>
    private void Retire(Entry entry)
    {
        lock (_gate)
            entry.State = DirectLinkState.Idle with { StaleUntil = entry.State.StaleUntil };
        entry.Peer = null;
        entry.Failures = 0;
        entry.RetryAt = 0;
    }

    /// <summary>A removed contact keeps its last known relays. An offer to an earlier key or relay ends.</summary>
    private void ReadContact(Entry entry)
    {
        if (PhoneStore.FindContactByNpub(_o.Db, entry.Npub) is not { } contact)
            return;
        entry.CloseRelays = PhoneStore.ContactRelays(_o.Db, entry.Npub);
        var isMoved =
            contact.KeyId != entry.Peer!.ContactKeyId
            || !RelayLists.Same(entry.CloseRelays, entry.Peer.Relays);
        if (isMoved)
            EndMovedOffer(entry);
    }

    /// <summary>The peer can no longer answer the offer, also when no new offer can go out yet.</summary>
    private void EndMovedOffer(Entry entry)
    {
        if (entry.State.Phase != LinkPhase.Offered)
            return;
        var failures = entry.Failures;
        Step(entry, new OfferExpired(entry.State.Sid));
        entry.Failures = failures;
        entry.RetryAt = 0;
    }

    /// <summary>An offer that won a crossing keeps the key that the peer wrote to, which can differ from the contact key.</summary>
    private bool HoldsValidOffer(string npub) =>
        _entries.TryGetValue(npub, out var entry)
        && entry is { State.Phase: LinkPhase.Offered, Peer: { } sent }
        && LinkPeer.Find(_o.Db, _o.Keys(), npub, sent.Key.Id) is { } peer
        && peer.IsSame(sent);

    private bool HoldsRoom(string npub) =>
        _entries.TryGetValue(npub, out var entry)
        && (entry.State.HoldsSlot || entry.State.Phase == LinkPhase.Offered);

    /// <summary>True when no peer that waits can get an offer now.</summary>
    private bool IsFull()
    {
        var links = 0;
        var offers = 0;
        foreach (var entry in _entries.Values)
        {
            links += entry.State.HoldsSlot ? 1 : 0;
            offers += entry.State.Phase == LinkPhase.Offered ? 1 : 0;
        }
        return links >= MaxLinks || offers >= MaxOffers;
    }

    private bool HoldsKey(KeyEntry wanted)
    {
        foreach (var key in _o.Keys())
        {
            if (key.Id == wanted.Id && key.Pub == wanted.Pub)
                return true;
        }
        return false;
    }

    /// <summary>False when the offer must be tried again at the next watch tick.</summary>
    private bool TryOffer(string npub)
    {
        if (_entries.TryGetValue(npub, out var held) && held.State.IsRefused)
            return false;
        if (LinkPeer.Find(_o.Db, _o.Keys(), npub) is not { } peer || !DirectOptIn.Has(_o.Db, npub))
            return false;
        var entry = EntryOf(npub);
        if (entry.State.HoldsSlot)
            return true;
        if (!HasRoom(entry) || !HasOfferRoom(entry) || NextOffer(entry) is not { } terms)
            return false;
        entry.OfferedAt = Now();
        Step(entry, new OfferDue(terms, HasRoom: true), peer);
        return entry.State.Phase == LinkPhase.Offered;
    }

    private void Receive(string npub, DirectOffer offer)
    {
        if (!DirectOptIn.Has(_o.Db, npub))
            return;
        var entry = EntryOf(npub);
        var body = offer.Body;
        var terms = new PeerTerms(body.Fp, body.Candidates);
        var hadRoom = HasRoom(entry);
        switch (body.Op)
        {
            case DirectOp.Offer:
                if (LinkPeer.Find(_o.Db, _o.Keys(), npub, offer.KeyId) is not { } peer)
                    return;
                Step(
                    entry,
                    new PeerOffered(
                        new OfferTerms(body.Sid, body.Exp),
                        terms,
                        peer.IsLower,
                        LinkReducer.Replaces(entry.State, new OfferTerms(body.Sid, body.Exp), peer.IsLower, HasRoom(entry))
                        && HasOfferRoom(entry)
                            ? NextOffer(entry)
                            : null,
                        HasRoom(entry)
                    ),
                    peer
                );
                break;
            case DirectOp.Answer when !HoldsValidOffer(npub):
                EndMovedOffer(entry);
                break;
            case DirectOp.Answer:
                Step(entry, new PeerAnswered(body.Sid, terms, HasRoom(entry)));
                break;
            case DirectOp.Close:
                Step(
                    entry,
                    new PeerClosed(
                        body.Sid,
                        body.Exp - DirectOfferGuard.SkewSeconds,
                        IsEarlier: _optedInAt.TryGetValue(npub, out var since) && offer.CreatedAt < since
                    )
                );
                break;
        }
        if (!hadRoom && entry.State.Phase != LinkPhase.Offered)
            _offered.Remove(npub);
    }

    private void Step(Entry entry, ALinkInput input, LinkPeer? peer = null)
    {
        var step = LinkReducer.Reduce(entry.State, input);
        var before = entry.State.Phase;
        lock (_gate)
            entry.State = step.State;
        if (before != step.State.Phase)
            NotePhase(entry, step.State.Phase);
        foreach (var effect in step.Effects)
        {
            if (Guarded(() => Run(entry, effect, peer)))
                continue;
            if (step.State.Phase == LinkPhase.Offered)
                Step(entry, new OfferExpired(step.State.Sid));
            else if (step.State.Phase == LinkPhase.Connecting)
                Step(entry, new ConnectFailed(step.State.Sid));
            else
                continue;
            return;
        }
    }

    private void Run(Entry entry, ALinkEffect effect, LinkPeer? peer)
    {
        switch (effect)
        {
            case SendOffer offer:
                Open(entry, offer.Terms.Sid, peer!);
                Send(entry, DirectOp.Offer, offer.Terms);
                break;
            case SendAnswer answer:
                Open(entry, answer.Terms.Sid, peer!);
                Send(entry, DirectOp.Answer, answer.Terms);
                entry.Attempt!.Connect(answer.Peer);
                break;
            case SendClose when entry.Peer is null:
                break;
            case SendClose close:
                entry.LastExp = Math.Max(Now() + OfferSeconds, entry.LastExp);
                Send(
                    entry,
                    DirectOp.Close,
                    new OfferTerms(close.Sid, entry.LastExp + DirectOfferGuard.SkewSeconds)
                );
                break;
            case ConnectPeer connect:
                entry.Attempt!.Connect(connect.Peer);
                break;
            case DropSockets:
                if (entry.Attempt is not { } attempt)
                    break;
                lock (_gate)
                    entry.Attempt = null;
                attempt.Stop();
                _work.Run(attempt.DisposeAsync);
                break;
            case RaiseChange change:
                Changed?.Invoke(new LinkChange(entry.Npub, change.Phase));
                break;
        }
    }

    private void Open(Entry entry, string sid, LinkPeer peer)
    {
        var certificate = LinkCertificate.Create(_o.Time);
        try
        {
            var attempt = new LinkAttempt(
                new LinkAttemptOptions
                {
                    Sid = sid,
                    Role = peer.Role,
                    Network = _o.Network,
                    Link = new LinkOptions
                    {
                        Identity = new LinkIdentity(peer.Key.Pub, peer.Pub, sid),
                        Certificate = certificate,
                        Pipeline = _o.Pipeline(),
                        Keys = _o.Keys,
                        Time = _o.Time,
                        Seen = _seen,
                    },
                    Gate = _handshakes,
                    Report = input => Post(() => Step(entry, input)),
                }
            );
            lock (_gate)
                entry.Attempt = attempt;
            entry.Peer = peer;
            entry.CloseRelays = peer.Relays;
            entry.Fingerprint = certificate.Fingerprint;
        }
        catch
        {
            certificate.Dispose();
            throw;
        }
    }

    private void Send(Entry entry, DirectOp op, OfferTerms terms)
    {
        var peer = entry.Peer!;
        if (op == DirectOp.Close)
            peer = peer with { Relays = entry.CloseRelays };
        var body = DirectBodyCodec.Encode(
            new DirectBody(
                op,
                terms.Sid,
                terms.Exp,
                entry.Fingerprint,
                T0: null,
                op == DirectOp.Close ? [] : entry.Attempt!.Candidates
            )
        );
        var stop = op == DirectOp.Close ? _stop.Token : entry.Attempt!.Stopped;
        _work.Run(async () =>
        {
            var isRefused = true;
            try
            {
                isRefused = await PublishAsync(peer, body, stop).ConfigureAwait(false)
                    is { Ok: [], Unconfirmed: [] };
            }
            finally
            {
                if (isRefused && op == DirectOp.Offer)
                    Post(() => Step(entry, new OfferExpired(terms.Sid)));
            }
        });
    }

    private ValueTask<PublishReport> PublishAsync(
        LinkPeer peer,
        string body,
        CancellationToken cancellationToken
    )
    {
        cancellationToken.ThrowIfCancellationRequested();
        var wrap = _wrapper.WrapTagged(
            new RumorDraft(NostrKinds.DirectOffer, "", [[NostrTags.Direct, body]]),
            peer.Key.Secret,
            peer.Pub
        );
        return RelayPublisher.PublishAsync(
            _o.Pool,
            peer.Relays,
            wrap,
            new PublishOptions { ConfirmMs = _o.ConfirmMs, ConfirmById = false },
            _o.Time,
            cancellationToken
        );
    }

    private OfferTerms? NextOffer(Entry entry)
    {
        var now = Now();
        if (!entry.Sent.TryTake(now))
            return null;
        entry.LastExp = Math.Max(now + OfferSeconds, entry.LastExp + 1);
        return new OfferTerms(
            Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(SidBytes)),
            entry.LastExp
        );
    }

    private bool HasRoom(Entry entry) =>
        CountOthers(entry, static state => state.HoldsSlot) < MaxLinks;

    private bool HasOfferRoom(Entry entry) =>
        CountOthers(entry, static state => state.Phase == LinkPhase.Offered) < MaxOffers;

    private int CountOthers(Entry entry, Func<DirectLinkState, bool> match)
    {
        var count = 0;
        foreach (var other in _entries.Values)
        {
            if (!ReferenceEquals(other, entry) && match(other.State))
                count++;
        }
        return count;
    }

    private Entry EntryOf(string npub)
    {
        if (_entries.TryGetValue(npub, out var held))
            return held;
        var entry = new Entry(npub);
        lock (_gate)
            _entries.Add(npub, entry);
        return entry;
    }

    private long Now() => _o.Time.GetUtcNow().ToUnixTimeSeconds();

    private sealed class Entry(string npub)
    {
        public string Npub { get; } = npub;

        public DirectLinkState State { get; set; } = DirectLinkState.Idle;

        public LinkAttempt? Attempt { get; set; }

        /// <summary>The peer of the last attempt. It stays after the attempt, so an opt-out can still send a close.</summary>
        public LinkPeer? Peer { get; set; }

        /// <summary>The relays that reach the peer now. An open offer still compares the relays of <see cref="Peer"/>.</summary>
        public IReadOnlyList<string> CloseRelays { get; set; } = [];

        public string Fingerprint { get; set; } = "";

        public RateWindow Sent { get; } = RateWindow.OfOneMinute();

        public long LastExp { get; set; }

        public long OfferedAt { get; set; }

        public int Failures { get; set; }

        public long RetryAt { get; set; }

        public long LiveAt { get; set; }
    }
}
