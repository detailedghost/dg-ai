using Dg.Phone.Nostr;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed class Presence
{
    public const int Fanout = 16;
    public const long MaxBeatGapMs = 6 * 60 * 1000;
    public const long OnlineGapSeconds = 2 * MaxBeatGapMs / 1000;
    public const int ReceiptIdsPerRumor = 32;
    public const int ReceiptBacklog = 256;
    public const int PingAnswerCap = 10;
    public const int BusyAnswerCap = 10;
    public const long RequestSkewSeconds = 5 * 60;
    public const int SeenLimit = 256;

    private const long PingWindowSeconds = 60;
    private const long SeenSeconds = 60 * 60;

    private readonly Lock _lock = new();
    private readonly PresenceOptions _options;
    private readonly GiftWrapper _wrapper;
    private readonly ReplayGuard _seen = new(SeenSeconds, SeenLimit);
    private readonly OrderedDictionary<string, PendingReceipt> _pending = new(
        StringComparer.Ordinal
    );
    private readonly Dictionary<string, List<long>> _answers = new(StringComparer.Ordinal);
    private bool _stopped;
    private Task? _flushing;
    private Task? _beating;
    private int _cursor;

    public Presence(PresenceOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _options = options;
        _wrapper = new GiftWrapper(options.Time);
    }

    public void Handle(ControlRumor control)
    {
        ArgumentNullException.ThrowIfNull(control);
        lock (_lock)
        {
            if (_stopped)
                return;
            var now = Now();
            if (AcceptControl(control, now) is not { } npub)
                return;
            SeenAt(npub, control.CreatedAt);
            if (control.Kind == NostrKinds.Receipt)
                ApplyReceipt(_options.Db, control, _options.Keys(), now);
            else if (control.Kind == NostrKinds.Presence && AsksForAck(control))
                AnswerPing(npub, control.WrapId, now);
        }
    }

    public void Stored(Message message)
    {
        ArgumentNullException.ThrowIfNull(message);
        lock (_lock)
        {
            if (_stopped || PhoneStore.FindContactByNpub(_options.Db, message.From) is null)
                return;
            SeenAt(message.From, message.Ts);
            QueueReceipt(message.From, message.Id, busy: false);
        }
    }

    public Task BeatAsync()
    {
        lock (_lock)
        {
            if (_stopped || _beating is not null)
                return _beating ?? Task.CompletedTask;
            if (!PhoneStore.ReadPresenceOn(_options.Db))
                return Task.CompletedTask;
            _beating = RunBeatAsync();
            return _beating;
        }
    }

    public void Stop()
    {
        lock (_lock)
        {
            _stopped = true;
            _pending.Clear();
        }
    }

    public async ValueTask SettleAsync()
    {
        while (true)
        {
            Task[] running;
            lock (_lock)
            {
                running = _flushing is null
                    ? (_beating is null ? [] : [_beating])
                    : (_beating is null ? [_flushing] : [_flushing, _beating]);
            }
            if (running.Length == 0)
                return;
            await Task.WhenAll(running);
        }
    }

    public static void ApplyReceipt(
        PhoneDb db,
        ControlRumor control,
        IReadOnlyList<KeyEntry> keys,
        long now
    )
    {
        KeyEntry? key = null;
        foreach (var entry in keys)
        {
            if (entry.Id == control.KeyId)
            {
                key = entry;
                break;
            }
        }
        if (key is null)
            return;
        var signer = NpubCodec.FromHex(control.From);
        var to = NpubCodec.FromHex(key.Pub);
        List<string> ids = [];
        var busy = false;
        foreach (var tag in control.Tags)
        {
            if (tag.Count < 2)
                continue;
            if (tag[0] == "e" && HandleRules.IsHex64(tag[1]) && ids.Count < ReceiptIdsPerRumor)
                ids.Add(tag[1]);
            else if (tag[0] == NostrTags.Busy && tag[1] == "1")
                busy = true;
        }
        foreach (var id in ids)
        {
            if (busy)
                db.MarkBusy(id, signer, to, now);
            else
                db.MarkDelivered(id, signer, to, now);
        }
    }

    private long Now() => _options.Time.GetUtcNow().ToUnixTimeSeconds();

    private static bool AsksForAck(ControlRumor control)
    {
        foreach (var tag in control.Tags)
        {
            if (tag.Count > 1 && tag[0] == NostrTags.Ack && tag[1] == "1")
                return true;
        }
        return false;
    }

    private string? AcceptControl(ControlRumor control, long now)
    {
        if (Math.Abs(now - control.CreatedAt) > RequestSkewSeconds)
            return null;
        var npub = NpubCodec.FromHex(control.From);
        if (PhoneStore.FindContactByNpub(_options.Db, npub) is null)
            return null;
        if (_seen.Has(control.Id, now))
            return null;
        _seen.Add(control.Id, now);
        return npub;
    }

    private void SeenAt(string npub, long at)
    {
        var now = Now();
        var when = Math.Min(at, now);
        var before = _options.Db.TouchLastSeen(npub, when);
        if (when >= now - OnlineGapSeconds && (before is null || before < now - OnlineGapSeconds))
            _options.OnOnline(NpubCodec.ToHex(npub));
    }

    private void AnswerPing(string npub, string id, long now)
    {
        if (!_answers.TryGetValue(npub, out var held))
            held = [];
        List<long> recent = [];
        foreach (var at in held)
        {
            if (at > now - PingWindowSeconds)
                recent.Add(at);
        }
        if (recent.Count >= PingAnswerCap + BusyAnswerCap)
            return;
        var busy = recent.Count >= PingAnswerCap;
        recent.Add(now);
        _answers[npub] = recent;
        QueueReceipt(npub, id, busy);
    }

    private void QueueReceipt(string npub, string id, bool busy)
    {
        if (!PhoneStore.ReadPresenceOn(_options.Db))
            return;
        var slot = $"{(busy ? "busy" : "ok")}:{npub}";
        if (!_pending.TryGetValue(slot, out var entry))
            entry = new PendingReceipt(npub, busy);
        if (entry.Ids.Count >= ReceiptBacklog || entry.Ids.Contains(id))
            return;
        entry.Ids.Add(id);
        _pending[slot] = entry;
        Pump();
    }

    private void Pump()
    {
        if (_flushing is not null || _stopped)
            return;
        _flushing = RunFlushAsync();
    }

    private async Task RunFlushAsync()
    {
        await Task.Yield();
        try
        {
            await FlushAsync();
        }
        finally
        {
            bool again;
            lock (_lock)
            {
                _flushing = null;
                again = _pending.Count > 0;
            }
            if (again)
            {
                lock (_lock)
                    Pump();
            }
        }
    }

    private async Task FlushAsync()
    {
        while (Live())
        {
            PendingReceipt next;
            lock (_lock)
            {
                if (_pending.Count == 0)
                    return;
                var slot = _pending.GetAt(0).Key;
                next = _pending[slot];
                _pending.Remove(slot);
            }
            for (var start = 0; start < next.Ids.Count && Live(); start += ReceiptIdsPerRumor)
            {
                var count = Math.Min(ReceiptIdsPerRumor, next.Ids.Count - start);
                List<IReadOnlyList<string>> tags = new(count + 1);
                for (var i = 0; i < count; i++)
                    tags.Add(["e", next.Ids[start + i]]);
                if (next.Busy)
                    tags.Add([NostrTags.Busy, "1"]);
                await SendAsync(next.Npub, NostrKinds.Receipt, tags);
            }
        }
    }

    private bool Live()
    {
        lock (_lock)
        {
            if (_stopped)
                return false;
            if (PhoneStore.ReadPresenceOn(_options.Db))
                return true;
            _pending.Clear();
            return false;
        }
    }

    private async Task RunBeatAsync()
    {
        await Task.Yield();
        try
        {
            var contacts = PhoneStore.ListContacts(_options.Db);
            var count = Math.Min(Fanout, contacts.Count);
            int start;
            lock (_lock)
                start = _cursor;
            for (var index = 0; index < count && Live(); index++)
                await SendAsync(
                    contacts[(start + index) % contacts.Count].Npub,
                    NostrKinds.Presence,
                    []
                );
            lock (_lock)
                _cursor = contacts.Count > 0 ? (start + count) % contacts.Count : 0;
        }
        finally
        {
            lock (_lock)
                _beating = null;
        }
    }

    private async Task SendAsync(string npub, int kind, IReadOnlyList<IReadOnlyList<string>> tags)
    {
        try
        {
            var contact = PhoneStore.FindContactByNpub(_options.Db, npub);
            KeyEntry? key = null;
            if (contact is not null)
            {
                foreach (var entry in _options.Keys())
                {
                    if (entry.Id == contact.KeyId)
                    {
                        key = entry;
                        break;
                    }
                }
            }
            if (key is null)
                return;
            var beat = kind == NostrKinds.Presence;
            var contactRelays = PhoneStore.ContactRelays(_options.Db, npub);
            var relays = beat ? BeatRelays.Of(contactRelays) : [.. contactRelays];
            if (relays.Count == 0)
                return;
            var draft = new RumorDraft(kind, "", tags);
            var recipient = NpubCodec.ToHex(npub);
            var wrapped = beat
                ? _wrapper.WrapEphemeral(draft, key.Secret, recipient)
                : _wrapper.WrapTagged(draft, key.Secret, recipient);
            await RelayPublisher.PublishAsync(
                _options.Pool,
                relays,
                wrapped,
                new PublishOptions { ConfirmMs = _options.ConfirmMs, ConfirmById = false },
                _options.Time,
                CancellationToken.None
            );
        }
        catch (Exception) { }
    }

    private sealed class PendingReceipt(string npub, bool busy)
    {
        public string Npub { get; } = npub;

        public bool Busy { get; } = busy;

        public List<string> Ids { get; } = [];
    }
}
