using System.Text;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Receive;

public sealed partial class InboxPipeline
{
    private enum AdmitStore
    {
        Stored,
        Duplicate,
        Held,
        Expired,
        Rejected,
    }

    private AdmitStore AdmitMessage(
        Message message,
        IReadOnlyList<KeyEntry> keys,
        NewContact? newContact,
        Reaccept? reaccept
    )
    {
        List<GateContact> own = new(keys.Count);
        List<string> ownNpubs = new(keys.Count);
        foreach (var key in keys)
        {
            var npub = NpubCodec.FromHex(key.Pub);
            own.Add(new GateContact(npub, "", key.Id));
            ownNpubs.Add(npub);
        }
        AdmitStore Admit() =>
            _db.Transaction(() =>
                message.Thread is { } thread
                    ? AdmitThreadMessage(message, thread, own, ownNpubs)
                    : AdmitDirectMessage(message, newContact, reaccept)
            );
        return message.Phi && message.Image is null ? _options.PhiVault.WriteLocked(Admit) : Admit();
    }

    private AdmitStore AdmitThreadMessage(
        Message message,
        ThreadMeta thread,
        List<GateContact> own,
        List<string> ownNpubs
    )
    {
        var admission = ThreadRules.LiveAdmission(
            thread.MemberNpubs,
            message.From,
            own,
            ThreadContacts()
        );
        if (admission.Kind == ThreadKind.Drop)
            return AdmitStore.Rejected;
        if (admission.Kind == ThreadKind.Hold)
        {
            var held = HoldThread(
                new HeldThread(
                    message.Id,
                    thread.RoomId,
                    message.From,
                    thread.MemberNpubs,
                    thread.Subject,
                    message.Text,
                    message.Ts,
                    message.Phi
                ),
                NowSeconds()
            );
            return held ? AdmitStore.Held : AdmitStore.Rejected;
        }
        if (_db.GetThread(thread.RoomId) is null)
        {
            var handle = ThreadRules.DedupeHandle(
                ThreadRules.HandleBody(thread.Subject, thread.RoomId),
                candidate => _db.GetThreadByHandle(candidate) is not null
            );
            _db.InsertThread(
                new ThreadRow(
                    thread.RoomId,
                    handle,
                    thread.Subject ?? "",
                    admission.KeyId!,
                    NowSeconds(),
                    "admit"
                )
            );
            foreach (var npub in thread.MemberNpubs)
                _db.InsertThreadMember(thread.RoomId, npub);
        }
        var inserted = StoreAndNote(
            message,
            new StoredRow(
                ThreadRules.Direction(message.From, ownNpubs),
                message.From,
                0,
                thread.RoomId,
                null,
                message.FromExt
            ),
            NowSeconds()
        );
        return inserted ? AdmitStore.Stored : NotInserted(message.Id);
    }

    private AdmitStore AdmitDirectMessage(
        Message message,
        NewContact? newContact,
        Reaccept? reaccept
    )
    {
        if (newContact is not null && PhoneStore.FindContactByNpub(_db, newContact.Npub) is null)
        {
            if (_db.KnownOrStale(message.Id, message.Ts))
                return NotInserted(message.Id);
            if (
                newContact.NumberSecret is not null
                && PhoneStore.ReadNumber(_db)?.Secret != newContact.NumberSecret
            )
                return AdmitStore.Rejected;
            if (
                !string.IsNullOrEmpty(newContact.InviteSecret)
                && !PhoneStore.ConsumeInvite(_db, newContact.InviteSecret)
            )
                return AdmitStore.Rejected;
            var baseHandle = HandleRules.IsHandle(newContact.SuggestedHandle)
                ? newContact.SuggestedHandle
                : Admission.UnknownCallerHandle;
            var handle = PhoneStore.NextFreeHandle(_db, baseHandle);
            var relays = newContact.Relays is { Count: > 0 }
                ? newContact.Relays
                : PhoneStore.ReadRelays(_db);
            var now = NowSeconds();
            PhoneStore.AddContact(
                _db,
                new ContactRecord(
                    newContact.Npub,
                    handle,
                    relays,
                    newContact.KeyId,
                    now,
                    newContact.Via == AdmissionVia.Number ? "number" : "invite",
                    null,
                    null,
                    null
                )
            );
            PhoneStore.AddPhoneNotice(_db, $"new contact +{handle}", now);
        }
        if (PhoneStore.FindContactByNpub(_db, message.From) is null)
            return AdmitStore.Rejected;
        var inserted = StoreAndNote(
            message,
            new StoredRow(
                "in",
                message.From,
                message.Call ? 1 : 0,
                null,
                message.Ext,
                message.FromExt
            ),
            NowSeconds()
        );
        if (!inserted)
            return NotInserted(message.Id);
        if (reaccept is not null)
            PhoneStore.SetContactKeyId(_db, reaccept.Npub, reaccept.KeyId);
        return AdmitStore.Stored;
    }

    /// <summary>The store also refuses a message whose row expired, and that one is not kept.</summary>
    private AdmitStore NotInserted(string id) =>
        _db.KeepsMessage(id) ? AdmitStore.Duplicate : AdmitStore.Expired;

    private List<GateContact> ThreadContacts()
    {
        var rows = _db.ListContacts();
        List<GateContact> contacts = new(rows.Count);
        foreach (var row in rows)
            contacts.Add(new GateContact(row.Npub, row.Handle, row.KeyId));
        return contacts;
    }

    private bool HoldThread(HeldThread held, long receivedAt)
    {
        _db.PruneHeldThreads();
        var hadNotice = _db.ReadHeldNotice() is not null;
        var inserted = _db.InsertPending(
            new PendingThreadWrite(
                held.RumorId,
                held.RoomId,
                held.SenderNpub,
                PhoneStore.RelaysJson(held.MemberNpubs),
                held.Subject,
                held.Phi ? PhiText.NotStored : held.Text,
                Math.Min(held.Ts, receivedAt),
                held.Phi
            )
        );
        if (!inserted)
            return _db.PendingByRumor(held.RumorId) is not null;
        var pending = _db.ListPending();
        List<PendingCapRow> rows = new(pending.Count);
        foreach (var row in pending)
            rows.Add(new PendingCapRow(row.RumorId, row.Sender, row.ReceivedAt));
        _db.DeletePending(ThreadRules.PendingIdsToDrop(rows));
        var survived = _db.PendingByRumor(held.RumorId) is not null;
        if (!survived && !hadNotice)
            return false;
        _db.SyncHeldNotice();
        if (survived)
            _log(ThreadRules.HeldLogLine(held.RoomId));
        return survived;
    }

    private bool StoreAndNote(Message message, StoredRow row, long now)
    {
        var inserted = StoreMessage(message, row, now);
        if (inserted && row.Direction == "in" && message.FromExt is { Length: > 0 } fromExt)
            _db.TouchContactExt(message.From, fromExt, message.Ts);
        return inserted;
    }

    private bool StoreMessage(Message message, StoredRow row, long now)
    {
        if (message.Phi && message.Image is null)
            return StorePhiText(message, row);
        var (text, fetch) = ImageAdmission(message, row.Direction, now);
        var inserted = _db.AddMessage(
            new MessageWrite(
                message.Id,
                row.Direction,
                message.Ts,
                message.From,
                row.Contact,
                text,
                row.Call,
                row.ThreadId,
                null,
                message.Phi,
                row.Ext,
                row.PeerExt
            )
        );
        if (inserted && fetch is not null)
            _db.AddImageFetch(fetch);
        return inserted;
    }

    private (string Text, ImageFetchWrite? Fetch) ImageAdmission(
        Message message,
        string direction,
        long now
    )
    {
        if (message.Image is not { } image || direction == "out")
            return (message.Text, null);
        if (!PhoneStore.ReadFilesOn(_db))
            return (ImageText.Unavailable("files are off"), null);
        var sender = NpubCodec.ToHex(message.From);
        if (_db.PendingImageCount() >= MaxPendingImages || _db.PendingImageCount(sender) >= MaxPendingImagesPerSender)
            return (ImageText.Unavailable("too many pending"), null);
        var offer = image.Offer;
        return (
            ImageText.Pending,
            new ImageFetchWrite(
                message.Id,
                sender,
                image.KeyId,
                offer.X,
                offer.Ox,
                offer.Size,
                offer.Key,
                offer.Nonce,
                now,
                now + (message.Phi ? PhoneDb.PhiTtlSeconds : PhoneDb.MessageTtlSeconds)
            )
        );
    }

    private bool StorePhiText(Message message, StoredRow row)
    {
        bool Add(string text) =>
            _db.AddMessage(
                new MessageWrite(
                    message.Id,
                    row.Direction,
                    message.Ts,
                    message.From,
                    row.Contact,
                    text,
                    row.Call,
                    row.ThreadId,
                    null,
                    true,
                    row.Ext,
                    row.PeerExt
                )
            );
        if (row.Direction == "out")
            return Add(PhiText.NotStored);
        var handle = PhoneStore.FindContactByNpub(_db, message.From)?.Handle
            ?? PhiText.UnknownSenderHandle;
        return Encoding.UTF8.GetByteCount(message.Text) > PhiText.MaxVaultBytes
            ? Add(PhiText.StorageFull(handle))
            : _options.PhiVault.Seal(_db, message, row, handle, Add);
    }
}
