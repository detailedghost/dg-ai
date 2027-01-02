using System.Runtime.CompilerServices;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb
{
    [MethodImpl(MethodImplOptions.Synchronized)]
    public void AddImageFetch(ImageFetchWrite row)
    {
        ArgumentNullException.ThrowIfNull(row);
        Run(
            """
            INSERT OR IGNORE INTO image_fetches (message_id, sender, key_id, x, ox, size, key, nonce, attempts, next_at, deadline)
            VALUES ($messageId, $sender, $keyId, $x, $ox, $size, $key, $nonce, 0, $nextAt, $deadline)
            """,
            ("$messageId", row.MessageId),
            ("$sender", row.Sender),
            ("$keyId", row.KeyId),
            ("$x", row.X),
            ("$ox", row.Ox),
            ("$size", row.Size),
            ("$key", row.Key),
            ("$nonce", row.Nonce),
            ("$nextAt", row.NextAt),
            ("$deadline", row.Deadline)
        );
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<ImageFetchRow> ImageFetches()
    {
        using var command = Command(
            "SELECT message_id, sender, key_id, x, ox, size, key, nonce, attempts, next_at, deadline FROM image_fetches ORDER BY next_at, message_id"
        );
        using var reader = command.ExecuteReader();
        List<ImageFetchRow> rows = [];
        while (reader.Read())
            rows.Add(
                new(
                    reader.GetString(0),
                    reader.GetString(1),
                    reader.GetString(2),
                    reader.GetString(3),
                    reader.GetString(4),
                    reader.GetInt64(5),
                    reader.GetString(6),
                    reader.GetString(7),
                    reader.GetInt64(8),
                    reader.GetInt64(9),
                    reader.GetInt64(10)
                )
            );
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool HasPlainImage(string ox) =>
        Exists(
            "SELECT 1 FROM messages WHERE direction = 'in' AND phi = 0 AND file IS NOT NULL AND json_extract(file, '$.sha256') = $ox LIMIT 1",
            ("$ox", ox)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public long PendingImageCount() => Count("SELECT COUNT(*) AS n FROM image_fetches");

    [MethodImpl(MethodImplOptions.Synchronized)]
    public long PendingImageCount(string sender) =>
        Count("SELECT COUNT(*) AS n FROM image_fetches WHERE sender = $sender", ("$sender", sender));

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void RetryImageFetchesFrom(string sender, long now) =>
        Run(
            "UPDATE image_fetches SET next_at = $now WHERE sender = $sender AND next_at > $now",
            ("$sender", sender),
            ("$now", now)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void DeferImageFetch(string id, long attempts, long nextAt) =>
        Run(
            "UPDATE image_fetches SET attempts = $attempts, next_at = $nextAt WHERE message_id = $id",
            ("$id", id),
            ("$attempts", attempts),
            ("$nextAt", nextAt)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void FinishImage(string id, string text, string? file) =>
        Transaction(() =>
        {
            Run("DELETE FROM image_fetches WHERE message_id = $id", ("$id", id));
            Run(
                "UPDATE messages SET text = $text, file = $file, read_at = NULL, attempts = 0 WHERE id = $id",
                ("$id", id),
                ("$text", text),
                ("$file", file)
            );
            Run("DELETE FROM ext_reads WHERE message_id = $id", ("$id", id));
        });

    [MethodImpl(MethodImplOptions.Synchronized)]
    public string? OutboxKeyId(string sha256)
    {
        using var command = Command(
            "SELECT key_id FROM outbox WHERE sha256 = $sha256",
            ("$sha256", sha256)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? reader.GetString(0) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<string> OutboxRecipients(string sha256)
    {
        using var command = Command(
            "SELECT pubkey FROM outbox_recipients WHERE sha256 = $sha256 ORDER BY pubkey",
            ("$sha256", sha256)
        );
        using var reader = command.ExecuteReader();
        List<string> pubkeys = [];
        while (reader.Read())
            pubkeys.Add(reader.GetString(0));
        return pubkeys;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool AddVaultItem(VaultItemRow row)
    {
        ArgumentNullException.ThrowIfNull(row);
        return Run(
                """
                INSERT OR IGNORE INTO vault_items (id, name, sender, type, size, key_period, created_at, expires_at, ext)
                VALUES ($id, $name, $sender, $type, $size, $keyPeriod, $createdAt, $expiresAt, $ext)
                """,
                ("$id", row.Id),
                ("$name", row.Name.ToLowerInvariant()),
                ("$sender", row.Sender),
                ("$type", row.Type),
                ("$size", row.Size),
                ("$keyPeriod", row.KeyPeriod),
                ("$createdAt", row.CreatedAt),
                ("$expiresAt", row.ExpiresAt),
                ("$ext", row.Ext)
            ) > 0;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool VaultNameTaken(string name) =>
        Exists("SELECT 1 FROM vault_items WHERE name = $name", ("$name", name.ToLowerInvariant()));

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void RemoveVaultItem(string id) =>
        Run("DELETE FROM vault_items WHERE id = $id", ("$id", id));

    private void RemoveOutbox(string sha256)
    {
        Run("DELETE FROM outbox_recipients WHERE sha256 = $sha256", ("$sha256", sha256));
        Run("DELETE FROM outbox WHERE sha256 = $sha256", ("$sha256", sha256));
    }
}
