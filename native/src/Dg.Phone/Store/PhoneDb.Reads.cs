using System.Runtime.CompilerServices;
using System.Security.Cryptography;

namespace Dg.Phone.Store;

public readonly record struct TakenRow(MessageRow Row, string Text, long Claim, bool Marked);

public sealed partial class PhoneDb
{
    private const int ClaimsPerSecond = 1_000_000;

    private const string ReadOrder = "ORDER BY ts, rowid";

    private const string Live = $"({ExpiredMessages}) IS NOT TRUE";

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<MessageRow> UnreadFor(string? ext)
    {
        using var command = ext is null
            ? Command(
                $"SELECT {MessageColumns} FROM messages WHERE direction = 'in' AND ext IS NULL AND read_at IS NULL AND {Live} {ReadOrder}",
                ("$cutoff", Now - MessageTtlSeconds),
                ("$phiCutoff", Now - PhiTtlSeconds)
            )
            : Command(
                $"""
                SELECT {MessageColumns} FROM messages
                WHERE ((direction = 'in' AND (ext IS NULL OR ext = $ext))
                    OR (direction = 'out' AND thread_id IS NOT NULL AND peer_ext IS NOT NULL AND peer_ext != $ext))
                AND NOT EXISTS (SELECT 1 FROM ext_reads WHERE message_id = messages.id AND ext = $ext) AND {Live} {ReadOrder}
                """,
                ("$ext", ext),
                ("$cutoff", Now - MessageTtlSeconds),
                ("$phiCutoff", Now - PhiTtlSeconds)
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
            var claim = ReadClaim();
            foreach (var row in UnreadFor(ext))
            {
                if (skip is not null && skip.Contains(row.Id))
                    continue;
                var changes = ext is null
                    ? Run("UPDATE messages SET read_at = $claim WHERE id = $id", ("$claim", claim), ("$id", row.Id))
                    : Run(
                        "INSERT OR IGNORE INTO ext_reads (message_id, ext, read_at) VALUES ($id, $ext, $claim)",
                        ("$id", row.Id),
                        ("$ext", ext),
                        ("$claim", claim)
                    );
                taken.Add(new TakenRow(row, render(row), claim, changes > 0));
            }
            return taken;
        }, lockWait);
    }

    /// <summary>A <c>read_at</c> value that names one reader, so only that reader can give it back. Every query tests <c>read_at</c> for null only.</summary>
    private long ReadClaim() => Now * ClaimsPerSecond + RandomNumberGenerator.GetInt32(ClaimsPerSecond);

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
                if (ext is null)
                    Run(
                        "UPDATE messages SET read_at = NULL WHERE id = $id AND read_at = $claim",
                        ("$id", taken.Row.Id),
                        ("$claim", taken.Claim)
                    );
                else
                    Run(
                        "DELETE FROM ext_reads WHERE message_id = $id AND ext = $ext AND read_at = $claim",
                        ("$id", taken.Row.Id),
                        ("$ext", ext),
                        ("$claim", taken.Claim)
                    );
            }
            return true;
        }, lockWait);
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<MessageRow> RecentMessages(long limit, string? contactNpub, string? threadId, string? ext, MessageFilter? filter = null)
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
        if (filter is not null)
            AddFilter(filter, where, args);
        where.Add(Live);
        args.Add(("$cutoff", Now - MessageTtlSeconds));
        args.Add(("$phiCutoff", Now - PhiTtlSeconds));
        var clause = $"WHERE {string.Join(" AND ", where)}";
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

    private static void AddFilter(MessageFilter filter, List<string> where, List<(string Name, object? Value)> args)
    {
        if (filter.Sender is not null)
        {
            where.Add("sender = $sender");
            args.Add(("$sender", filter.Sender));
        }
        if (filter.PeerExt is not null)
        {
            where.Add("peer_ext = $peerExt");
            args.Add(("$peerExt", filter.PeerExt));
        }
        if (filter.Direction is not null)
        {
            where.Add("direction = $direction");
            args.Add(("$direction", filter.Direction));
        }
        if (filter.Since is { } since)
        {
            where.Add("ts >= $since");
            args.Add(("$since", since));
        }
        if (filter.Grep is not null)
        {
            where.Add("instr(lower(text), lower($grep)) > 0");
            args.Add(("$grep", filter.Grep));
        }
    }

    private static bool IsRoomRowOfAnother(MessageRow row, string ext) =>
        row is { Direction: "out", ThreadId: not null, PeerExt: { } sender } && sender != ext;

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<(string Ext, long Count)> WaitingByExtension()
    {
        using var command = Command(
            $"""
            SELECT ext, COUNT(*) FROM messages WHERE direction = 'in' AND ext IS NOT NULL
            AND NOT EXISTS (SELECT 1 FROM ext_reads WHERE message_id = messages.id AND ext = messages.ext) AND {Live} GROUP BY ext ORDER BY ext
            """,
            ("$cutoff", Now - MessageTtlSeconds),
            ("$phiCutoff", Now - PhiTtlSeconds)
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
