using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

internal sealed record FeedRowInput(string Id, string Fingerprint, Envelope Title, Envelope? Meta, Envelope? Url);

public sealed partial class DaemonDb
{
    private const int FeedInsertChunk = 250;

    /// <summary>Inserts in chunks of one transaction each; a fingerprint the job already has is skipped.</summary>
    internal List<int> InsertFeedItems(string jobId, IReadOnlyList<FeedRowInput> rows, DateTimeOffset at)
    {
        var inserted = new List<int>();
        for (var start = 0; start < rows.Count; start += FeedInsertChunk)
        {
            var from = start;
            Immediate(() =>
            {
                for (var i = from; i < Math.Min(rows.Count, from + FeedInsertChunk); i++)
                {
                    var row = rows[i];
                    using var command = Command(
                        """
                        INSERT INTO feed_items (
                            id, job_id, fingerprint, created_at,
                            title_ciphertext, title_iv, title_tag,
                            meta_ciphertext, meta_iv, meta_tag,
                            url_ciphertext, url_iv, url_tag
                        ) VALUES ($id, $job, $fingerprint, $createdAt, $title, $titleNonce, $titleTag, $meta, $metaNonce, $metaTag, $url, $urlNonce, $urlTag)
                        ON CONFLICT(job_id, fingerprint) DO NOTHING
                        RETURNING id
                        """,
                        ("$id", row.Id),
                        ("$job", jobId),
                        ("$fingerprint", row.Fingerprint),
                        ("$createdAt", Iso(at)),
                        ("$title", row.Title.Ciphertext),
                        ("$titleNonce", row.Title.Nonce),
                        ("$titleTag", row.Title.Tag),
                        ("$meta", row.Meta?.Ciphertext),
                        ("$metaNonce", row.Meta?.Nonce),
                        ("$metaTag", row.Meta?.Tag),
                        ("$url", row.Url?.Ciphertext),
                        ("$urlNonce", row.Url?.Nonce),
                        ("$urlTag", row.Url?.Tag)
                    );
                    if (command.ExecuteScalar() is not null)
                        inserted.Add(i);
                }
                return 0;
            });
        }
        return inserted;
    }

    internal Dictionary<string, long> CountUnreadByJob()
    {
        using var command = Command("SELECT job_id, COUNT(*) AS count FROM feed_items WHERE read_at IS NULL GROUP BY job_id");
        using var reader = command.ExecuteReader();
        var counts = new Dictionary<string, long>(StringComparer.Ordinal);
        while (reader.Read())
            counts[reader.GetString(0)] = reader.GetInt64(1);
        return counts;
    }

    /// <summary>Removes the rows past the limit of each job, keeping the newest.</summary>
    internal long PruneFeedItems(int limit) =>
        Immediate(() =>
        {
            var jobs = new List<string>();
            using (var command = Command("SELECT id FROM scheduled_jobs"))
            using (var reader = command.ExecuteReader())
            {
                while (reader.Read())
                    jobs.Add(reader.GetString(0));
            }
            long removed = 0;
            foreach (var job in jobs)
            {
                using var boundary = Command(
                    "SELECT seq FROM feed_items WHERE job_id = $job ORDER BY seq DESC LIMIT 1 OFFSET $offset",
                    ("$job", job),
                    ("$offset", limit - 1)
                );
                if (boundary.ExecuteScalar() is not long seq)
                    continue;
                removed += Run("DELETE FROM feed_items WHERE job_id = $job AND seq < $seq", ("$job", job), ("$seq", seq));
            }
            return removed;
        });
}
