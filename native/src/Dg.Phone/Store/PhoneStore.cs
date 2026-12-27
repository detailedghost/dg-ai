using Microsoft.Data.Sqlite;
using System.Security.Cryptography;
using Dg.Phone.Crypto;

namespace Dg.Phone.Store;

public sealed record NumberRecord(string? Secret, string As, long? RotatedAt);

public sealed record ContactRecord(
    string Npub,
    string Handle,
    IReadOnlyList<string> Relays,
    string KeyId,
    long AddedAt,
    string Via,
    long? LastSeen,
    string? OriginNpub,
    string? Runtime
);

public sealed record InviteRecord(
    string Secret,
    long ExpiresAt,
    string AsName,
    string? Name,
    string KeyId,
    IReadOnlyList<string> Relays
);

public static class PhoneStore
{
    public const string FallbackSelfName = "dg";
    public const string DefaultNumberKeyId = "default";
    public const string PublishConfirmSetting = "publish_confirm_ms";

    internal const string DirectLinksSetting = "direct_links";
    private const string KeyConflictWarnedSetting = "key_conflict_warned";
    private const string KeyCheckpointPendingSetting = "key_checkpoint_pending";
    private const string KeyStorePendingPrefix = "key_store_pending:";
    private const string NumberSetting = "number";
    private const string RelaysSetting = "relays";
    private const string NumberKeySetting = "number_key";
    private const string DriftSetting = "listener_drift";
    private const string AdmissionEpochSetting = "admission_epoch";
    private const string CursorSetting = "cursor";
    private const string FilesSetting = "files";
    private const string PresenceSetting = "presence";
    private const string RosterSetting = "roster";

    public static IReadOnlyList<string> DefaultRelays { get; } =
    ["wss://relay.damus.io", "wss://nos.lol", "wss://relay.primal.net"];

    public static NumberRecord? ReadNumber(PhoneDb db)
    {
        ArgumentNullException.ThrowIfNull(db);
        if (db.GetJson(NumberSetting) is not { } json)
            return null;
        using var document = System.Text.Json.JsonDocument.Parse(json);
        var root = document.RootElement;
        if (root.ValueKind != System.Text.Json.JsonValueKind.Object)
            return null;
        return new NumberRecord(
            Property(root, "secret"),
            Property(root, "as") ?? FallbackSelfName,
            root.TryGetProperty("rotatedAt", out var rotated)
            && rotated.ValueKind == System.Text.Json.JsonValueKind.Number
            && rotated.TryGetInt64(out var rotatedAt)
                ? rotatedAt
                : null
        );
    }

    public static long ReadAdmissionEpoch(PhoneDb db) =>
        SettingsJson.ReadLong(db.GetJson(AdmissionEpochSetting)) ?? 0;

    public static long BumpAdmissionEpoch(PhoneDb db)
    {
        var next = ReadAdmissionEpoch(db) + 1;
        db.SetJson(AdmissionEpochSetting, SettingsJson.Number(next));
        return next;
    }

    public static string ResolvedSelfName(PhoneDb db) => ReadNumber(db)?.As ?? FallbackSelfName;

    public static IReadOnlyList<string> ReadRelays(PhoneDb db) =>
        SettingsJson.ReadStringArray(db.GetJson(RelaysSetting)) ?? DefaultRelays;

    public static List<string> SubscriptionRelays(PhoneDb db)
    {
        List<string> relays = [];
        HashSet<string> seen = [];
        foreach (var relay in ReadRelays(db))
        {
            if (seen.Add(relay))
                relays.Add(relay);
        }
        foreach (var invite in LiveInvites(db))
        {
            foreach (var relay in invite.Relays)
            {
                if (seen.Add(relay))
                    relays.Add(relay);
            }
        }
        foreach (var contact in ListContacts(db))
        {
            foreach (var relay in contact.Relays)
            {
                if (seen.Add(relay))
                    relays.Add(relay);
            }
        }
        return relays;
    }

    public static string? NumberKeyId(PhoneDb db) =>
        SettingsJson.ReadString(db.GetJson(NumberKeySetting))
        ?? SettingsJson.ReadString(
            db.SetOnce(NumberKeySetting, SettingsJson.Quote(DefaultNumberKeyId))
        );

    public static bool MarkKeyInStore(PhoneDb db, string id, ReadOnlySpan<byte> secret)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(id);
        var key = secret.ToArray();
        var cleared = false;
        var moved = db.Transaction(() =>
        {
            var existing = db.GetKey(id);
            if (existing is { Nsec: { } held } && !SameKey(held, key))
                return false;
            cleared = existing?.Nsec is not null;
            db.PutKey(new KeyWrite(id, null, 1));
            if (cleared)
                db.SetJson(KeyCheckpointPendingSetting, SettingsJson.Quote(Guid.NewGuid().ToString("N")));
            return true;
        });
        if (moved && cleared)
            RetryPendingCheckpoint(db, wait: true);
        return moved;
    }

    private static bool SameKey(string held, ReadOnlySpan<byte> secret)
    {
        try
        {
            return CryptographicOperations.FixedTimeEquals(Nip19.DecodeNsec(held.Trim()), secret);
        }
        catch (NostrCryptoException)
        {
            return false;
        }
    }

    public static bool RetryPendingCheckpoint(PhoneDb db, bool wait = false) => RetryPendingCheckpoint(db, wait, null);

    internal static bool RetryPendingCheckpoint(PhoneDb db, bool wait, Action? afterCheckpoint)
    {
        ArgumentNullException.ThrowIfNull(db);
        try
        {
            if (db.GetJson(KeyCheckpointPendingSetting) is not { } generation)
                return true;
            if (!db.CheckpointTruncate(wait))
                return false;
            afterCheckpoint?.Invoke();
            if (!wait)
                return db.TryDeleteJson(KeyCheckpointPendingSetting, generation);
            db.DeleteJson(KeyCheckpointPendingSetting, generation);
            return true;
        }
        catch (SqliteException)
        {
            return false;
        }
    }

    public static string? ReadUnfinishedKey(PhoneDb db, string id)
    {
        ArgumentNullException.ThrowIfNull(db);
        return SettingsJson.ReadString(db.GetJson(KeyStorePendingPrefix + id));
    }

    public static void SaveUnfinishedKey(PhoneDb db, string id, string pubkey)
    {
        ArgumentNullException.ThrowIfNull(db);
        db.SetJson(KeyStorePendingPrefix + id, SettingsJson.Quote(pubkey));
    }

    public static void ClearUnfinishedKey(PhoneDb db, string id)
    {
        ArgumentNullException.ThrowIfNull(db);
        if (db.GetJson(KeyStorePendingPrefix + id) is { } saved)
            db.DeleteJson(KeyStorePendingPrefix + id, saved);
    }

    public static bool TakeKeyConflictWarning(PhoneDb db, string id)
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(id);
        if (db.GetJson(KeyConflictWarnedSetting) is not null)
            return false;
        db.SetJson(KeyConflictWarnedSetting, SettingsJson.Quote(id));
        return true;
    }

    public static long ReadCursor(PhoneDb db) =>
        SettingsJson.ReadLong(db.GetJson(CursorSetting)) ?? 0;

    public static void WriteCursor(PhoneDb db, long cursor) =>
        db.SetJson(CursorSetting, SettingsJson.Number(cursor));

    public static double? ReadPublishConfirm(PhoneDb db) =>
        SettingsJson.ReadFiniteNumber(db.GetJson(PublishConfirmSetting));

    public static bool ReadFilesOn(PhoneDb db) =>
        SettingsJson.ReadBool(db.GetJson(FilesSetting)) == true;

    public static bool ReadPresenceOn(PhoneDb db) =>
        SettingsJson.ReadBool(db.GetJson(PresenceSetting)) != false;

    public static bool ReadRosterOn(PhoneDb db) =>
        SettingsJson.ReadBool(db.GetJson(RosterSetting)) != false;

    public static List<ContactRecord> ListContacts(PhoneDb db)
    {
        var rows = db.ListContacts();
        List<ContactRecord> records = new(rows.Count);
        foreach (var row in rows)
            records.Add(ToContactRecord(row));
        return records;
    }

    public static ContactRecord? FindContactByHandle(PhoneDb db, string handle) =>
        db.GetContactByHandle(handle) is { } row ? ToContactRecord(row) : null;

    public static ContactRecord? FindContactByNpub(PhoneDb db, string npub) =>
        db.GetContactByNpub(npub) is { } row ? ToContactRecord(row) : null;

    public static IReadOnlyList<string> ContactRelays(PhoneDb db, string npub) =>
        FindContactByNpub(db, npub) is { Relays.Count: > 0 } contact
            ? contact.Relays
            : ReadRelays(db);

    public static string NextFreeHandle(PhoneDb db, string baseHandle)
    {
        if (db.GetContactByHandle(baseHandle) is null)
            return baseHandle;
        for (var suffix = 2; ; suffix++)
        {
            var candidate = $"{baseHandle}-{suffix}";
            if (db.GetContactByHandle(candidate) is null)
                return candidate;
        }
    }

    public static void AddContact(PhoneDb db, ContactRecord record) =>
        db.PutContact(ToWrite(record));

    public static bool InsertNewContact(PhoneDb db, ContactRecord record) =>
        db.InsertContact(ToWrite(record));

    public static ContactRecord RemoveContact(PhoneDb db, string handle)
    {
        if (handle.StartsWith('#'))
            throw new PhoneStoreException(
                $"{handle} is a group, not a contact; groups have no remove verb, and contacts remove takes a +handle"
            );
        var existing = db.GetContactByHandle(handle)
            ?? throw new PhoneStoreException($"no contact +{handle}");
        db.RemoveContact(existing.Npub);
        BumpAdmissionEpoch(db);
        return ToContactRecord(existing);
    }

    public static void SetContactKeyId(PhoneDb db, string npub, string keyId) =>
        db.SetContactKeyId(npub, keyId);

    public static List<InviteRecord> LiveInvites(PhoneDb db)
    {
        var rows = db.ListLiveInvites();
        List<InviteRecord> records = new(rows.Count);
        foreach (var row in rows)
            records.Add(ToInviteRecord(row));
        return records;
    }

    public static bool ConsumeInvite(PhoneDb db, string secret)
    {
        var consumed = db.ConsumeInvite(secret);
        if (consumed)
            BumpAdmissionEpoch(db);
        return consumed;
    }

    public static void AddPhoneNotice(PhoneDb db, string text, long now)
    {
        var id =
            $"phone-notice-{now}-{Convert.ToHexStringLower(RandomNumberGenerator.GetBytes(4))}";
        db.AddMessage(
            new MessageWrite(id, "in", now, PhoneDb.SystemSender, PhoneDb.SystemSender, text, 0)
        );
    }

    public static void NotePhoneDrift(PhoneDb db, string token, string text, long now)
    {
        if (SettingsJson.ReadString(db.GetJson(DriftSetting)) == token)
            return;
        db.SetJson(DriftSetting, SettingsJson.Quote(token));
        AddPhoneNotice(db, text, now);
    }

    public static string PubkeyHex(string npub)
    {
        try
        {
            return Convert.ToHexStringLower(Nip19.DecodeNpub(npub));
        }
        catch (NostrCryptoException)
        {
            throw new PhoneStoreException($"contact must be an npub, got \"{npub}\"");
        }
    }

    internal static string RelaysJson(IReadOnlyList<string> relays) => SettingsJson.Array(relays);

    private static string? Property(System.Text.Json.JsonElement root, string name) =>
        root.TryGetProperty(name, out var value)
        && value.ValueKind == System.Text.Json.JsonValueKind.String
            ? value.GetString()
            : null;

    private static ContactWrite ToWrite(ContactRecord record) =>
        new(
            record.Npub,
            record.Handle,
            RelaysJson(record.Relays),
            record.KeyId,
            record.AddedAt,
            record.Via,
            record.OriginNpub,
            record.Runtime
        );

    private static ContactRecord ToContactRecord(ContactRow row) =>
        new(
            row.Npub,
            row.Handle,
            SettingsJson.ReadStringArray(row.Relays)
                ?? throw new PhoneStoreException($"contact +{row.Handle} has no relay list"),
            row.KeyId,
            row.AddedAt,
            row.Via,
            row.LastSeen,
            string.IsNullOrEmpty(row.OriginNpub) ? null : row.OriginNpub,
            string.IsNullOrEmpty(row.Runtime) ? null : row.Runtime
        );

    private static InviteRecord ToInviteRecord(InviteRow row)
    {
        IReadOnlyList<string> relays = [];
        if (row.Relays.Length > 0)
        {
            try
            {
                relays = SettingsJson.ReadStringArray(row.Relays) ?? [];
            }
            catch (System.Text.Json.JsonException) { }
        }
        return new InviteRecord(row.Secret, row.ExpiresAt, row.AsName, row.Name, row.KeyId, relays);
    }
}
