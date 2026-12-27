using Dg.Core.Output;
using Dg.Phone.Direct.Offer;
using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed partial class InboxPipeline : IInboxPipeline
{
    public const int MaxPendingImages = 32;

    private readonly Lock _state = new();
    private readonly InboxOptions _options;
    private readonly PhoneDb _db;
    private readonly Presence _presence;
    private readonly DirectOfferGuard? _directGuard;
    private readonly Action<string> _log;
    private readonly BoundedIdSet _loggedDrops = new(Seen.IdLimit);
    private readonly BackgroundWork _background = new();
    private Gate _gate;
    private long _epoch;

    public InboxPipeline(InboxOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _options = options;
        _db = options.Db;
        _presence = options.Presence;
        _directGuard = options.DirectOffers is { } offers ? new DirectOfferGuard(offers) : null;
        _log = options.Log ?? WriteStderr;
        _epoch = PhoneStore.ReadAdmissionEpoch(_db);
        _gate = Gate.From(_db);
    }

    public ICatchUpSession BeginCatchUp()
    {
        lock (_state)
            return new CatchUpSession(this, Gate.From(_db));
    }

    public LiveVerdict AdmitLive(NostrEvent wrap, IReadOnlyList<KeyEntry> keys, long now)
    {
        ArgumentNullException.ThrowIfNull(wrap);
        ArgumentNullException.ThrowIfNull(keys);
        lock (_state)
        {
            var result = Classifier.Classify(wrap, keys, CachedGate(), now);
            if (result is not (ClassifiedAdmitted or ClassifiedProbe or ClassifiedControl or ClassifiedDirectOffer))
                result = Classifier.Classify(wrap, keys, RereadGate(), now);
            switch (result)
            {
                case ClassifiedControl control:
                    OnControl(control.Control);
                    return LiveVerdict.Known;
                case ClassifiedDirectOffer direct:
                    return OnDirectOffer(direct.Offer, now);
                case ClassifiedHeld held:
                    return HoldThread(held.Held, NowSeconds())
                        ? LiveVerdict.Held
                        : LiveVerdict.Stranger;
                case ClassifiedDropped dropped:
                    LogDrop(dropped.Drop);
                    return LiveVerdict.Stranger;
                case ClassifiedAdmitted admitted:
                    return OnAdmitted(admitted.Admitted, keys);
                default:
                    return LiveVerdict.Known;
            }
        }
    }

    public bool Keeps(NostrEvent wrap, IReadOnlyList<KeyEntry> keys)
    {
        ArgumentNullException.ThrowIfNull(wrap);
        ArgumentNullException.ThrowIfNull(keys);
        lock (_state)
        {
            _db.PruneMessages();
            if (_db.GetMessage(wrap.Id!) is not null)
                return true;
            if (Nip59.Unwrap(wrap, keys).Rumor is not { } rumor)
                return false;
            var id = ThreadRules.RowId(rumor);
            return _db.GetMessage(id) is not null || _db.PendingByRumor(id) is not null;
        }
    }

    public ValueTask SettleAsync() => _background.SettleAsync();

    private static void WriteStderr(string line) => OutputWriter.Err.WriteLine(line);

    private long NowSeconds() => _options.Time.GetUtcNow().ToUnixTimeSeconds();

    private Gate CachedGate()
    {
        if (PhoneStore.ReadAdmissionEpoch(_db) != _epoch)
            RememberAdmission();
        return _gate;
    }

    private Gate RereadGate()
    {
        RememberAdmission();
        return _gate;
    }

    private void RememberAdmission()
    {
        _epoch = PhoneStore.ReadAdmissionEpoch(_db);
        _gate = Gate.From(_db);
    }

    private void LogDrop(Dropped drop)
    {
        if (!_loggedDrops.Add(drop.Id))
            return;
        _log(drop.LogLine());
    }

    private void OnControl(ControlRumor control)
    {
        _presence.Handle(control);
        if (control.Kind == NostrKinds.FileRequest)
            _options.OnFileRequest?.Invoke(control);
        if (control.Kind == NostrKinds.Roster && _options.Rosters is { } rosters)
            _background.Run(() => rosters.HandleIncomingAsync(control, CancellationToken.None));
    }

    private LiveVerdict OnDirectOffer(DirectRumor classified, long now)
    {
        var npub = NpubCodec.FromHex(classified.From);
        var offer = classified with { FromContact = PhoneStore.FindContactByNpub(_db, npub) is not null };
        var verdict = _directGuard?.Admit(offer, now) ?? DirectVerdict.NotContact;
        if (verdict == DirectVerdict.Accepted)
            return LiveVerdict.Known;
        LogDrop(new Dropped(offer.WrapId, DropReason.NotChat));
        return offer.FromContact && _directGuard is not null
            ? LiveVerdict.Known
            : LiveVerdict.Stranger;
    }

    private LiveVerdict OnAdmitted(Admitted admitted, IReadOnlyList<KeyEntry> keys)
    {
        var stored = AdmitMessage(admitted.Message, keys, admitted.NewContact, admitted.Reaccept);
        if (stored == AdmitStore.Stored)
        {
            _presence.Stored(admitted.Message);
            if (admitted.NewContact is { } added && _options.Rosters is { } rosters)
                _background.Run(() => rosters.AnnounceAsync(added.Npub, CancellationToken.None));
        }
        RememberAdmission();
        _options.OnMail?.Invoke();
        return stored switch
        {
            AdmitStore.Rejected or AdmitStore.Expired => LiveVerdict.Rejected,
            AdmitStore.Held => LiveVerdict.Held,
            _ => LiveVerdict.Admitted,
        };
    }
}
