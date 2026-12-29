using System.Runtime.CompilerServices;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store;

public readonly record struct MessageInserted(string Id, string? Ext, string? PeerExt);

public sealed partial class PhoneDb
{
    private const long EarlyReceiptSeconds = 10 * 60;
    private const long EarlyReceiptLimit = 256;
    private const string MessageColumns =
        "id, direction, ts, sender, contact, text, call, read_at, attempts, thread_id, file, phi, received_at, delivered_at, ext, peer_ext";

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool AddMessage(MessageWrite message)
    {
        ArgumentNullException.ThrowIfNull(message);
        if (message.Direction != "out")
            PruneMessagesThrottled();
        var changes = Insert(message);
        if (message.Direction == "out")
            TryPruneMessages();
        return changes;
    }

    private bool Insert(MessageWrite message)
    {
        if (message.Ts < Now - MessageTtlSeconds || ExpiredId(message.Id))
            return false;
        var changes = Run(
            """
            INSERT OR IGNORE INTO messages (id, direction, ts, sender, contact, text, call, read_at, attempts, thread_id, file, phi, received_at, ext, peer_ext)
            VALUES ($id, $direction, $ts, $sender, $contact, $text, $call, $readAt, 0, $threadId, $file, $phi, $receivedAt, $ext, $peerExt)
            """,
            ("$id", message.Id),
            ("$direction", message.Direction),
            ("$ts", message.Ts),
            ("$sender", message.Sender),
            ("$contact", message.Contact),
            ("$text", message.Text),
            ("$call", message.Call),
            ("$readAt", message.Direction == "out" ? Now : null),
            ("$threadId", message.ThreadId),
            ("$file", message.File),
            ("$phi", message.Phi ? 1L : 0L),
            ("$receivedAt", Now),
            ("$ext", message.Ext),
            ("$peerExt", message.PeerExt)
        );
        if (changes > 0 && message.Direction == "out")
            ApplyEarlyReceipts(message.Id);
        if (changes > 0)
            NoteInserted(new MessageInserted(message.Id, message.Ext, message.PeerExt));
        return changes > 0;
    }

    public event Action<MessageInserted>? MessageCommitted;

    private void NoteInserted(MessageInserted row)
    {
        _inserted.Add(row);
        if (_depth == 0)
            FlushInserted();
    }

    private void FlushInserted()
    {
        if (_inserted.Count == 0)
            return;
        var batch = _inserted.ToArray();
        _inserted.Clear();
        var handler = MessageCommitted;
        if (handler is null)
            return;
        foreach (var item in batch)
        {
            try
            {
                handler(item);
            }
            catch (Exception e) when (e is not OutOfMemoryException) { }
        }
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public MessageRow? GetMessage(string id)
    {
        using var command = Command(
            $"SELECT {MessageColumns} FROM messages WHERE id = $id",
            ("$id", id)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? ReadMessage(reader) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void MarkRead(IReadOnlyList<string> ids)
    {
        ArgumentNullException.ThrowIfNull(ids);
        Transaction(() =>
        {
            for (var i = 0; i < ids.Count; i++)
                Run(
                    "UPDATE messages SET read_at = $now WHERE id = $id",
                    ("$now", Now),
                    ("$id", ids[i])
                );
        });
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public MessageRow? NextDeliverable(long cap)
    {
        using var command = Command(
            $"""
            SELECT {MessageColumns} FROM messages WHERE direction = 'in' AND read_at IS NULL AND attempts < $cap AND sender != $sender AND NOT ({ExpiredMessages}) AND NOT EXISTS (SELECT 1 FROM image_fetches WHERE message_id = messages.id) ORDER BY ts, id LIMIT 1
            """,
            ("$cap", cap),
            ("$sender", SystemSender),
            ("$cutoff", Now - MessageTtlSeconds),
            ("$phiCutoff", Now - PhiTtlSeconds)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? ReadMessage(reader) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<MessageRow> StuckMessages(long cap)
    {
        using var command = Command(
            $"""
            SELECT {MessageColumns} FROM messages WHERE direction = 'in' AND read_at IS NULL AND attempts >= $cap AND sender != $sender AND NOT ({ExpiredMessages}) AND NOT EXISTS (SELECT 1 FROM image_fetches WHERE message_id = messages.id) ORDER BY ts, id
            """,
            ("$cap", cap),
            ("$sender", SystemSender),
            ("$cutoff", Now - MessageTtlSeconds),
            ("$phiCutoff", Now - PhiTtlSeconds)
        );
        using var reader = command.ExecuteReader();
        List<MessageRow> rows = [];
        while (reader.Read())
            rows.Add(ReadMessage(reader));
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public long BumpAttempts(string id) =>
        Transaction(() =>
        {
            Run("UPDATE messages SET attempts = attempts + 1 WHERE id = $id", ("$id", id));
            using var command = Command(
                "SELECT attempts FROM messages WHERE id = $id",
                ("$id", id)
            );
            using var reader = command.ExecuteReader();
            return reader.Read() ? reader.GetInt64(0) : 0;
        });

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool MarkDelivered(string id, string signer, string to, long at)
    {
        if (ApplyDelivered(id, signer, to, at))
            return true;
        if (
            Exists(
                "SELECT 1 FROM messages WHERE id = $id UNION ALL SELECT 1 FROM pings WHERE id = $id",
                ("$id", id)
            )
        )
            return false;
        Run(
            "INSERT OR IGNORE INTO early_receipts (id, signer, recipient, at) VALUES ($id, $signer, $to, $at)",
            ("$id", id),
            ("$signer", signer),
            ("$to", to),
            ("$at", at)
        );
        Run(
            "DELETE FROM early_receipts WHERE rowid NOT IN (SELECT rowid FROM early_receipts ORDER BY at DESC, rowid DESC LIMIT $limit)",
            ("$limit", EarlyReceiptLimit)
        );
        return false;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool MarkBusy(string id, string signer, string to, long at) =>
        Run(
            "UPDATE pings SET busy_at = $at WHERE id = $id AND delivered_at IS NULL AND busy_at IS NULL AND contact = $signer AND sender = $to",
            ("$id", id),
            ("$signer", signer),
            ("$to", to),
            ("$at", at)
        ) > 0;

    private bool ApplyDelivered(string id, string signer, string to, long at)
    {
        var message = Run(
            """
            UPDATE messages SET delivered_at = $at
            WHERE id = $id AND direction = 'out' AND delivered_at IS NULL AND sender = $to
            AND ((thread_id IS NULL AND contact = $signer)
                OR (thread_id IS NOT NULL AND EXISTS (SELECT 1 FROM thread_members WHERE thread_id = messages.thread_id AND npub = $signer)))
            """,
            ("$id", id),
            ("$signer", signer),
            ("$to", to),
            ("$at", at)
        );
        if (message > 0)
            return true;
        return Run(
                "UPDATE pings SET delivered_at = $at WHERE id = $id AND delivered_at IS NULL AND contact = $signer AND sender = $to",
                ("$id", id),
                ("$signer", signer),
                ("$to", to),
                ("$at", at)
            ) > 0;
    }

    private void ApplyEarlyReceipts(string id)
    {
        List<(string Signer, string Recipient, long At)> held = [];
        using (
            var command = Command(
                "SELECT signer, recipient, at FROM early_receipts WHERE id = $id AND at >= $oldest ORDER BY at",
                ("$id", id),
                ("$oldest", Now - EarlyReceiptSeconds)
            )
        )
        using (var reader = command.ExecuteReader())
        {
            while (reader.Read())
                held.Add((reader.GetString(0), reader.GetString(1), reader.GetInt64(2)));
        }
        foreach (var (signer, recipient, at) in held)
            ApplyDelivered(id, signer, recipient, at);
        Run("DELETE FROM early_receipts WHERE id = $id", ("$id", id));
    }

    /// <summary>True when AddMessage would refuse this id and time: too old, stored already, or expired.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool KnownOrStale(string id, long ts) =>
        ts < Now - MessageTtlSeconds
        || Exists("SELECT 1 FROM messages WHERE id = $id", ("$id", id))
        || ExpiredId(id);

    /// <summary>True also for an expired PHI row that no prune has removed yet.</summary>
    private bool ExpiredId(string id) =>
        Exists(
            """
            SELECT 1 FROM expired_ids WHERE id = $id AND expires_at > $now
            UNION ALL SELECT 1 FROM pending_threads WHERE rumor_id = $id AND phi = 1 AND received_at < $phiCutoff
            UNION ALL SELECT 1 FROM messages WHERE id = $id AND phi = 1 AND received_at < $phiCutoff
            """,
            ("$id", id),
            ("$now", Now),
            ("$phiCutoff", Now - PhiTtlSeconds)
        );

    private static MessageRow ReadMessage(SqliteDataReader reader) =>
        new(
            reader.GetString(0),
            reader.GetString(1),
            reader.GetInt64(2),
            reader.GetString(3),
            reader.GetString(4),
            reader.GetString(5),
            reader.GetInt64(6),
            NullableLong(reader, 7),
            reader.GetInt64(8),
            NullableString(reader, 9),
            NullableString(reader, 10),
            reader.GetInt64(11),
            reader.GetInt64(12),
            NullableLong(reader, 13),
            NullableString(reader, 14),
            NullableString(reader, 15)
        );
}
