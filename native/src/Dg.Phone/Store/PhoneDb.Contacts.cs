using System.Runtime.CompilerServices;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb
{
    private const long ContactExtLimit = 16;
    private const long HeldRosterLimit = 8;
    private const string ContactColumns =
        "npub, handle, relays, key_id, added_at, via, last_seen, origin_npub, runtime";

    [MethodImpl(MethodImplOptions.Synchronized)]
    public KeyRow? GetKey(string id)
    {
        using var command = Command(
            "SELECT id, nsec, in_store, created_at FROM keys WHERE id = $id",
            ("$id", id)
        );
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new KeyRow(
                reader.GetString(0),
                NullableString(reader, 1),
                reader.GetInt64(2),
                reader.GetInt64(3)
            )
            : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void PutKey(KeyWrite row)
    {
        ArgumentNullException.ThrowIfNull(row);
        Run(
            """
            INSERT INTO keys (id, nsec, in_store, created_at) VALUES ($id, $nsec, $inStore, $createdAt)
            ON CONFLICT(id) DO UPDATE SET nsec = $nsec, in_store = $inStore
            """,
            ("$id", row.Id),
            ("$nsec", row.Nsec),
            ("$inStore", row.InStore),
            ("$createdAt", Now)
        );
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public KeyRow EnsureKeyRow(string id, Func<(string? Nsec, long InStore)> makeDefault)
    {
        ArgumentNullException.ThrowIfNull(id);
        ArgumentNullException.ThrowIfNull(makeDefault);
        return Transaction(() =>
        {
            if (GetKey(id) is { } existing)
                return existing;
            var (nsec, inStore) = makeDefault();
            Run(
                "INSERT OR IGNORE INTO keys (id, nsec, in_store, created_at) VALUES ($id, $nsec, $inStore, $createdAt)",
                ("$id", id),
                ("$nsec", nsec),
                ("$inStore", inStore),
                ("$createdAt", Now)
            );
            return GetKey(id)!;
        });
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<string> ListKeyIds()
    {
        using var command = Command("SELECT id FROM keys ORDER BY id");
        using var reader = command.ExecuteReader();
        List<string> ids = [];
        while (reader.Read())
            ids.Add(reader.GetString(0));
        return ids;
    }

    /// <summary>A hash that changes when a key row is added, removed, or changed.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public string KeysStamp()
    {
        using var command = Command("SELECT id, in_store, nsec FROM keys ORDER BY id");
        using var reader = command.ExecuteReader();
        var rows = new StringBuilder();
        while (reader.Read())
            rows.Append(reader.GetString(0)).Append(':').Append(reader.GetInt64(1)).Append(':').Append(NullableString(reader, 2)).Append('\n');
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(rows.ToString())));
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public ContactRow? GetContactByNpub(string npub) => QueryContact("npub = $value", npub);

    [MethodImpl(MethodImplOptions.Synchronized)]
    public ContactRow? GetContactByHandle(string handle) => QueryContact("handle = $value", handle);

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<ContactRow> ListContacts()
    {
        using var command = Command($"SELECT {ContactColumns} FROM contacts ORDER BY handle");
        using var reader = command.ExecuteReader();
        List<ContactRow> rows = [];
        while (reader.Read())
            rows.Add(ReadContact(reader));
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool InsertContact(ContactWrite row)
    {
        ArgumentNullException.ThrowIfNull(row);
        return Run(
                """
                INSERT INTO contacts (npub, handle, relays, key_id, added_at, via, origin_npub, runtime)
                VALUES ($npub, $handle, $relays, $keyId, $addedAt, $via, $origin, $runtime)
                ON CONFLICT DO NOTHING
                """,
                ("$npub", row.Npub),
                ("$handle", row.Handle),
                ("$relays", row.Relays),
                ("$keyId", row.KeyId),
                ("$addedAt", row.AddedAt),
                ("$via", row.Via),
                ("$origin", row.OriginNpub),
                ("$runtime", row.Runtime)
            ) > 0;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void PutContact(ContactWrite row)
    {
        ArgumentNullException.ThrowIfNull(row);
        Run(
            """
            INSERT INTO contacts (npub, handle, relays, key_id, added_at, via, origin_npub, runtime)
            VALUES ($npub, $handle, $relays, $keyId, $addedAt, $via, $origin, $runtime)
            ON CONFLICT(npub) DO UPDATE SET handle = $handle, relays = $relays, key_id = $keyId, via = $via,
                origin_npub = $origin, runtime = $runtime
            """,
            ("$npub", row.Npub),
            ("$handle", row.Handle),
            ("$relays", row.Relays),
            ("$keyId", row.KeyId),
            ("$addedAt", row.AddedAt),
            ("$via", row.Via),
            ("$origin", row.OriginNpub),
            ("$runtime", row.Runtime)
        );
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void SetContactKeyId(string npub, string keyId) =>
        Run(
            "UPDATE contacts SET key_id = $keyId WHERE npub = $npub",
            ("$keyId", keyId),
            ("$npub", npub)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public long? TouchLastSeen(string npub, long at) =>
        Transaction(() =>
        {
            long? before;
            using (
                var command = Command(
                    "SELECT last_seen FROM contacts WHERE npub = $npub",
                    ("$npub", npub)
                )
            )
            using (var reader = command.ExecuteReader())
                before = reader.Read() ? NullableLong(reader, 0) : null;
            Run(
                "UPDATE contacts SET last_seen = max(coalesce(last_seen, 0), $at) WHERE npub = $npub",
                ("$npub", npub),
                ("$at", at)
            );
            return before;
        });

    /// <summary>Also ends the direct link opt-in, so a contact that rings again starts without it.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public void RemoveContact(string npub) =>
        Transaction(() =>
        {
            Run("DELETE FROM contacts WHERE npub = $npub", ("$npub", npub));
            RemoveDirectLink(npub);
        });

    private void RemoveDirectLink(string npub)
    {
        List<string>? linked;
        try
        {
            linked = SettingsJson.ReadStringArray(GetJson(PhoneStore.DirectLinksSetting));
        }
        catch (JsonException)
        {
            return;
        }
        if (linked?.RemoveAll(held => held == npub) > 0)
            SetJson(PhoneStore.DirectLinksSetting, SettingsJson.Array(linked));
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void TouchContactExt(string npub, string ext, long at) =>
        Transaction(() =>
        {
            Run(
                """
                INSERT INTO contact_exts (npub, ext, last_seen) SELECT $npub, $ext, $at WHERE EXISTS (SELECT 1 FROM contacts WHERE npub = $npub)
                ON CONFLICT(npub, ext) DO UPDATE SET last_seen = max(last_seen, $at)
                """,
                ("$npub", npub),
                ("$ext", ext),
                ("$at", at)
            );
            Run(
                "DELETE FROM contact_exts WHERE npub = $npub AND ext NOT IN (SELECT ext FROM contact_exts WHERE npub = $npub ORDER BY last_seen DESC, ext LIMIT $limit)",
                ("$npub", npub),
                ("$limit", ContactExtLimit)
            );
        });

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void PutIdentity(string handle, string keyId, string runtime) =>
        Transaction(() =>
        {
            Run(
                """
                INSERT INTO identities (handle, key_id, runtime) VALUES ($handle, $keyId, $runtime)
                ON CONFLICT(handle) DO UPDATE SET key_id = $keyId, runtime = $runtime
                """,
                ("$handle", handle),
                ("$keyId", keyId),
                ("$runtime", runtime)
            );
            DeleteJson(UnusedKeyPrefix + keyId);
        });

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<IdentityRow> ListIdentities()
    {
        using var command = Command(
            "SELECT handle, key_id, runtime FROM identities ORDER BY handle"
        );
        using var reader = command.ExecuteReader();
        List<IdentityRow> rows = [];
        while (reader.Read())
            rows.Add(new(reader.GetString(0), reader.GetString(1), reader.GetString(2)));
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<string> IdentityHandlesByAge()
    {
        using var command = Command("SELECT handle FROM identities ORDER BY rowid");
        using var reader = command.ExecuteReader();
        List<string> handles = [];
        while (reader.Read())
            handles.Add(reader.GetString(0));
        return handles;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void RemoveIdentity(string handle) =>
        Run("DELETE FROM identities WHERE handle = $handle", ("$handle", handle));

    [MethodImpl(MethodImplOptions.Synchronized)]
    public string? ReadRosterSent(string npub)
    {
        using var command = Command(
            "SELECT hash FROM roster_sent WHERE npub = $npub",
            ("$npub", npub)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? reader.GetString(0) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void WriteRosterSent(string npub, string hash) =>
        Run(
            """
            INSERT INTO roster_sent (npub, hash, at) VALUES ($npub, $hash, $at)
            ON CONFLICT(npub) DO UPDATE SET hash = $hash, at = $at
            """,
            ("$npub", npub),
            ("$hash", hash),
            ("$at", Now)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void ClearRosterSent(string npub) =>
        Run("DELETE FROM roster_sent WHERE npub = $npub", ("$npub", npub));

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void HoldRoster(string npub, string body, string intent) =>
        Transaction(() =>
        {
            if (!Exists("SELECT 1 FROM roster_held WHERE npub = $npub", ("$npub", npub)))
            {
                if (Count("SELECT count(*) AS n FROM roster_held") >= HeldRosterLimit)
                    Run(
                        "DELETE FROM roster_held WHERE npub = (SELECT npub FROM roster_held ORDER BY at, npub LIMIT 1)"
                    );
            }
            Run(
                """
                INSERT INTO roster_held (npub, body, intent, at) VALUES ($npub, $body, $intent, $at)
                ON CONFLICT(npub) DO UPDATE SET body = $body, intent = $intent, at = $at
                """,
                ("$npub", npub),
                ("$body", body),
                ("$intent", intent),
                ("$at", Now)
            );
        });

    [MethodImpl(MethodImplOptions.Synchronized)]
    public HeldRoster? TakeHeldRoster(string npub)
    {
        HeldRoster? held;
        using (
            var command = Command(
                "SELECT body, intent FROM roster_held WHERE npub = $npub",
                ("$npub", npub)
            )
        )
        using (var reader = command.ExecuteReader())
            held = reader.Read() ? new HeldRoster(reader.GetString(0), reader.GetString(1)) : null;
        if (held is null)
            return null;
        Run("DELETE FROM roster_held WHERE npub = $npub", ("$npub", npub));
        return held;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<InviteRow> ListLiveInvites()
    {
        using var command = Command(
            "SELECT secret, expires_at, as_name, name, key_id, relays FROM invites WHERE expires_at > $now ORDER BY expires_at",
            ("$now", Now)
        );
        using var reader = command.ExecuteReader();
        List<InviteRow> rows = [];
        while (reader.Read())
            rows.Add(
                new(
                    reader.GetString(0),
                    reader.GetInt64(1),
                    reader.GetString(2),
                    NullableString(reader, 3),
                    reader.GetString(4),
                    reader.GetString(5)
                )
            );
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool ConsumeInvite(string secret) =>
        Run(
            "DELETE FROM invites WHERE secret = $secret AND expires_at > $now",
            ("$secret", secret),
            ("$now", Now)
        ) > 0;

    private ContactRow? QueryContact(string where, string value)
    {
        using var command = Command(
            $"SELECT {ContactColumns} FROM contacts WHERE {where}",
            ("$value", value)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? ReadContact(reader) : null;
    }

    private static ContactRow ReadContact(SqliteDataReader reader) =>
        new(
            reader.GetString(0),
            reader.GetString(1),
            reader.GetString(2),
            reader.GetString(3),
            reader.GetInt64(4),
            reader.GetString(5),
            NullableLong(reader, 6),
            NullableString(reader, 7),
            NullableString(reader, 8)
        );
}
