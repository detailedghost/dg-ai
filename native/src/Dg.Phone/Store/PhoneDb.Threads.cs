using System.Runtime.CompilerServices;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb
{
    private const string HeldNoticeId = "phone-held-threads";
    private const string ThreadColumns = "id, handle, subject, key_id, created_at, via";
    private const string PendingColumns =
        "rumor_id, room_id, sender, members, subject, text, ts, noticed, received_at, phi";

    [MethodImpl(MethodImplOptions.Synchronized)]
    public ThreadRow? GetThread(string id) => QueryThread("id = $value", id);

    [MethodImpl(MethodImplOptions.Synchronized)]
    public ThreadRow? GetThreadByHandle(string handle) => QueryThread("handle = $value", handle);

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void InsertThread(ThreadRow row)
    {
        ArgumentNullException.ThrowIfNull(row);
        Run(
            """
            INSERT INTO threads (id, handle, subject, key_id, created_at, via)
            VALUES ($id, $handle, $subject, $keyId, $createdAt, $via)
            """,
            ("$id", row.Id),
            ("$handle", row.Handle),
            ("$subject", row.Subject),
            ("$keyId", row.KeyId),
            ("$createdAt", row.CreatedAt),
            ("$via", row.Via)
        );
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void InsertThreadMember(string threadId, string npub) =>
        Run(
            "INSERT INTO thread_members (thread_id, npub) VALUES ($threadId, $npub)",
            ("$threadId", threadId),
            ("$npub", npub)
        );

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<string> ListThreadMemberNpubs(string threadId)
    {
        using var command = Command(
            "SELECT npub FROM thread_members WHERE thread_id = $threadId ORDER BY npub",
            ("$threadId", threadId)
        );
        using var reader = command.ExecuteReader();
        List<string> npubs = [];
        while (reader.Read())
            npubs.Add(reader.GetString(0));
        return npubs;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool InsertPending(PendingThreadWrite row)
    {
        ArgumentNullException.ThrowIfNull(row);
        if (ExpiredId(row.RumorId))
            return false;
        return Run(
                """
                INSERT OR IGNORE INTO pending_threads (rumor_id, room_id, sender, members, subject, text, ts, noticed, received_at, phi)
                VALUES ($rumorId, $roomId, $sender, $members, $subject, $text, $ts, 0, $receivedAt, $phi)
                """,
                ("$rumorId", row.RumorId),
                ("$roomId", row.RoomId),
                ("$sender", row.Sender),
                ("$members", row.Members),
                ("$subject", row.Subject),
                ("$text", row.Text),
                ("$ts", row.Ts),
                ("$receivedAt", Now),
                ("$phi", row.Phi ? 1L : 0L)
            ) > 0;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public PendingThreadRow? PendingByRumor(string rumorId)
    {
        using var command = Command(
            $"SELECT {PendingColumns} FROM pending_threads WHERE rumor_id = $rumorId",
            ("$rumorId", rumorId)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? ReadPending(reader) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public List<PendingThreadRow> ListPending()
    {
        using var command = Command(
            $"SELECT {PendingColumns} FROM pending_threads ORDER BY received_at, rumor_id"
        );
        using var reader = command.ExecuteReader();
        List<PendingThreadRow> rows = [];
        while (reader.Read())
            rows.Add(ReadPending(reader));
        return rows;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void DeletePending(IReadOnlyList<string> ids)
    {
        ArgumentNullException.ThrowIfNull(ids);
        for (var i = 0; i < ids.Count; i++)
            Run("DELETE FROM pending_threads WHERE rumor_id = $id", ("$id", ids[i]));
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public HeldNotice? ReadHeldNotice()
    {
        using var command = Command(
            "SELECT text, ts FROM messages WHERE id = 'phone-held-threads'"
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? new HeldNotice(reader.GetString(0), reader.GetInt64(1)) : null;
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void SyncHeldNotice()
    {
        var rooms = Count("SELECT COUNT(DISTINCT room_id) FROM pending_threads");
        if (rooms == 0)
        {
            Run("DELETE FROM messages WHERE id = 'phone-held-threads'");
            return;
        }
        UpsertHeldNotice(rooms == 1 ? "1 held group" : $"{rooms} held groups");
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void UpsertHeldNotice(string text)
    {
        Run(
            """
            INSERT INTO messages (id, direction, ts, sender, contact, text, call, read_at, attempts, thread_id)
            VALUES ($id, 'in', $ts, $sender, $sender, $text, 0, NULL, 0, NULL)
            ON CONFLICT(id) DO UPDATE SET text = $text, ts = $ts, read_at = NULL, attempts = 0
            """,
            ("$id", HeldNoticeId),
            ("$ts", Now),
            ("$sender", SystemSender),
            ("$text", text)
        );
        Run("DELETE FROM ext_reads WHERE message_id = 'phone-held-threads'");
        NoteInserted(new MessageInserted(HeldNoticeId, null, null));
    }

    private ThreadRow? QueryThread(string where, string value)
    {
        using var command = Command(
            $"SELECT {ThreadColumns} FROM threads WHERE {where}",
            ("$value", value)
        );
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new ThreadRow(
                reader.GetString(0),
                reader.GetString(1),
                reader.GetString(2),
                reader.GetString(3),
                reader.GetInt64(4),
                reader.GetString(5)
            )
            : null;
    }

    private static PendingThreadRow ReadPending(SqliteDataReader reader) =>
        new(
            reader.GetString(0),
            reader.GetString(1),
            reader.GetString(2),
            reader.GetString(3),
            NullableString(reader, 4),
            reader.GetString(5),
            reader.GetInt64(6),
            reader.GetInt64(7),
            reader.GetInt64(8),
            reader.GetInt64(9)
        );
}
