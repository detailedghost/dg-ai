using Dg.Daemon.Crypto;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Store;

public sealed partial class DaemonDb
{
    internal long InsertMessage(string sessionId, string id, string role, DateTimeOffset at, Envelope body, string? attachmentId, string? subagentName) =>
        Immediate(() =>
        {
            EnsureSessionRowCore(sessionId, at);
            using var command = Command(
                """
                INSERT INTO messages (id, session_id, role, created_at, body_ciphertext, body_iv, body_tag, attachment_id, subagent_name)
                VALUES ($id, $sessionId, $role, $createdAt, $ciphertext, $nonce, $tag, $attachmentId, $subagentName)
                RETURNING seq
                """,
                ("$id", id),
                ("$sessionId", sessionId),
                ("$role", role),
                ("$createdAt", Iso(at)),
                ("$ciphertext", body.Ciphertext),
                ("$nonce", body.Nonce),
                ("$tag", body.Tag),
                ("$attachmentId", attachmentId),
                ("$subagentName", subagentName)
            );
            return Convert.ToInt64(command.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture);
        });

    internal RawMessageRow? ClaimMessage(string sessionId, string claimId, long nowMs, double leaseCutoff)
    {
        using var command = Command(
            MessageSql.Claim,
            ("$claimId", claimId),
            ("$now", nowMs),
            ("$leaseCutoff", leaseCutoff),
            ("$sessionId", sessionId)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? ReadMessage(reader) : null;
    }

    internal bool AckMessage(string sessionId, string claimId, long nowMs)
    {
        using var command = Command(MessageSql.Ack, ("$now", nowMs), ("$sessionId", sessionId), ("$claimId", claimId));
        using var reader = command.ExecuteReader();
        return reader.Read();
    }

    internal void DropMessageRow(string id, long nowMs) =>
        Run("UPDATE messages SET delivered_at = $now WHERE id = $id", ("$now", nowMs), ("$id", id));

    internal List<RawMessageRow> ReadMessages(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        var rows = new List<RawMessageRow>();
        using var command = Command(sql, args);
        using var reader = command.ExecuteReader();
        while (reader.Read())
            rows.Add(ReadMessage(reader));
        return rows;
    }

    internal int PruneMessages(int limit)
    {
        Run("PRAGMA secure_delete = ON");
        var removed = Immediate(() =>
        {
            var sessionIds = new List<string>();
            using (var command = Command("SELECT id FROM sessions"))
            using (var reader = command.ExecuteReader())
            {
                while (reader.Read())
                    sessionIds.Add(reader.GetString(0));
            }
            var total = 0;
            foreach (var sessionId in sessionIds)
            {
                long? boundary;
                using (var command = Command(MessageSql.PruneBoundary, ("$sessionId", sessionId), ("$offset", (long)limit - 1)))
                {
                    boundary = command.ExecuteScalar() is long seq ? seq : null;
                }
                if (boundary is { } cut)
                    total += Run(MessageSql.PruneDelete, ("$sessionId", sessionId), ("$boundary", cut));
            }
            return total;
        });
        Count("PRAGMA wal_checkpoint(TRUNCATE)");
        return removed;
    }

    internal int RecoverStaleClaims()
    {
        var total = 0;
        foreach (var table in ClaimableTables)
            total += Run($"UPDATE {table} SET claim_id = NULL, claimed_at = NULL WHERE delivered_at IS NULL AND claim_id IS NOT NULL");
        return total;
    }

    private static readonly string[] ClaimableTables = ["messages", "agent_messages"];

    private static RawMessageRow ReadMessage(SqliteDataReader reader) =>
        new(
            reader.GetInt64(0),
            reader.GetString(1),
            reader.GetString(2),
            reader.GetString(3),
            Blob(reader, 4),
            Blob(reader, 5),
            Blob(reader, 6),
            Text(reader, 7),
            Text(reader, 8)
        );
}
