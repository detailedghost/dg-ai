using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public sealed partial class DaemonDb
{
    internal long InsertStatusEvent(string sessionId, DateTimeOffset at, Func<long, Envelope> seal) =>
        Immediate(() =>
        {
            EnsureSessionRowCore(sessionId, at);
            Run(
                """
                INSERT INTO status_events (session_id, created_at, progress_ciphertext, progress_iv, progress_tag)
                VALUES ($sessionId, $createdAt, X'', X'', X'')
                """,
                ("$sessionId", sessionId),
                ("$createdAt", Iso(at))
            );
            var seq = Count("SELECT last_insert_rowid()");
            var envelope = seal(seq);
            Run(
                "UPDATE status_events SET progress_ciphertext = $ciphertext, progress_iv = $nonce, progress_tag = $tag WHERE seq = $seq",
                ("$ciphertext", envelope.Ciphertext),
                ("$nonce", envelope.Nonce),
                ("$tag", envelope.Tag),
                ("$seq", seq)
            );
            return seq;
        });

    internal List<RawStatusRow> ReadStatusEvents(string sessionId)
    {
        var rows = new List<RawStatusRow>();
        using var command = Command(
            "SELECT seq, created_at, progress_ciphertext, progress_iv, progress_tag FROM status_events WHERE session_id = $sessionId ORDER BY seq ASC",
            ("$sessionId", sessionId)
        );
        using var reader = command.ExecuteReader();
        while (reader.Read())
            rows.Add(new RawStatusRow(reader.GetInt64(0), reader.GetString(1), Blob(reader, 2), Blob(reader, 3), Blob(reader, 4)));
        return rows;
    }
}
