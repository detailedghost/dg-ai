using System.Runtime.CompilerServices;

namespace Dg.Phone.Store;

public readonly record struct TakenRow(MessageRow Row, string Text, long At, bool Marked);

public sealed partial class PhoneDb
{
    private const string SameRow = "id = $id AND ts = $ts AND text = $text AND file IS $file";

    private const string ReadOrder = "ORDER BY ts, rowid";

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<MessageRow> UnreadFor(string? ext)
    {
        using var command = ext is null
            ? Command(
                $"SELECT {MessageColumns} FROM messages WHERE direction = 'in' AND ext IS NULL AND read_at IS NULL {ReadOrder}"
            )
            : Command(
                $"""
                SELECT {MessageColumns} FROM messages
                WHERE ((direction = 'in' AND (ext IS NULL OR ext = $ext))
                    OR (direction = 'out' AND thread_id IS NOT NULL AND peer_ext IS NOT NULL AND peer_ext != $ext))
                AND NOT EXISTS (SELECT 1 FROM ext_reads WHERE message_id = messages.id AND ext = $ext) {ReadOrder}
                """,
                ("$ext", ext)
            );
        return ReadRows(command);
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<TakenRow> TakeUnreadFor(string? ext, IReadOnlySet<string>? skip, Func<MessageRow, string> render, TimeSpan? lockWait = null)
    {
        ArgumentNullException.ThrowIfNull(render);
        return Transaction(() =>
        {
            List<TakenRow> taken = [];
            foreach (var row in UnreadFor(ext))
            {
                if (skip is not null && skip.Contains(row.Id))
                    continue;
                var at = Now;
                var changes = ext is null
                    ? Run("UPDATE messages SET read_at = $now WHERE id = $id", ("$now", at), ("$id", row.Id))
                    : Run(
                        "INSERT OR IGNORE INTO ext_reads (message_id, ext, read_at) VALUES ($id, $ext, $now)",
                        ("$id", row.Id),
                        ("$ext", ext),
                        ("$now", at)
                    );
                taken.Add(new TakenRow(row, render(row), at, changes > 0));
            }
            return taken;
        }, lockWait);
    }

    /// <summary>Gives back marks of one take. A row that changed since then was unread again, so its mark belongs to another reader.</summary>
    [MethodImpl(MethodImplOptions.Synchronized)]
    public void ReleaseUnread(string? ext, IEnumerable<TakenRow> rows, TimeSpan? lockWait = null)
    {
        ArgumentNullException.ThrowIfNull(rows);
        Transaction(() =>
        {
            foreach (var taken in rows)
            {
                if (!taken.Marked)
                    continue;
                List<(string, object?)> args =
                [
                    ("$id", taken.Row.Id),
                    ("$ts", taken.Row.Ts),
                    ("$text", taken.Row.Text),
                    ("$file", taken.Row.File),
                    ("$at", taken.At),
                ];
                if (ext is not null)
                    args.Add(("$ext", ext));
                Run(
                    ext is null
                        ? $"UPDATE messages SET read_at = NULL WHERE {SameRow} AND read_at = $at"
                        : $"DELETE FROM ext_reads WHERE message_id = (SELECT id FROM messages WHERE {SameRow}) AND ext = $ext AND read_at = $at",
                    [.. args]
                );
            }
            return true;
        }, lockWait);
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<MessageRow> RecentMessages(long limit, string? contactNpub, string? threadId, string? ext)
    {
        List<string> where = [];
        List<(string Name, object? Value)> args = [("$limit", limit)];
        if (threadId is not null)
        {
            where.Add("thread_id = $thread");
            args.Add(("$thread", threadId));
        }
        else if (contactNpub is not null)
        {
            where.Add("contact = $contact");
            where.Add("thread_id IS NULL");
            args.Add(("$contact", contactNpub));
        }
        if (ext is null)
            where.Add("ext IS NULL");
        else
        {
            where.Add("(ext IS NULL OR ext = $ext)");
            args.Add(("$ext", ext));
        }
        var clause = where.Count > 0 ? $"WHERE {string.Join(" AND ", where)}" : "";
        using var command = Command(
            $"SELECT {MessageColumns} FROM messages {clause} ORDER BY ts DESC, rowid DESC LIMIT $limit",
            [.. args]
        );
        var rows = ReadRows(command);
        rows.Reverse();
        if (ext is null)
            return rows;
        for (var i = 0; i < rows.Count; i++)
        {
            if (rows[i].Direction == "out" && !IsRoomRowOfAnother(rows[i], ext))
                continue;
            using var read = Command(
                "SELECT read_at FROM ext_reads WHERE message_id = $id AND ext = $ext",
                ("$id", rows[i].Id),
                ("$ext", ext)
            );
            var value = read.ExecuteScalar();
            rows[i] = rows[i] with { ReadAt = value is long at ? at : null };
        }
        return rows;
    }

    private static bool IsRoomRowOfAnother(MessageRow row, string ext) =>
        row is { Direction: "out", ThreadId: not null, PeerExt: { } sender } && sender != ext;

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<(string Ext, long Count)> WaitingByExtension()
    {
        using var command = Command(
            """
            SELECT ext, COUNT(*) FROM messages WHERE direction = 'in' AND ext IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM ext_reads WHERE message_id = messages.id AND ext = messages.ext) GROUP BY ext ORDER BY ext
            """
        );
        using var reader = command.ExecuteReader();
        List<(string, long)> rows = [];
        while (reader.Read())
            rows.Add((reader.GetString(0), reader.GetInt64(1)));
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public long DataVersion() => Count("PRAGMA data_version");

    private static List<MessageRow> ReadRows(Microsoft.Data.Sqlite.SqliteCommand command)
    {
        using var reader = command.ExecuteReader();
        List<MessageRow> rows = [];
        while (reader.Read())
            rows.Add(ReadMessage(reader));
        return rows;
    }
}
