namespace Dg.Daemon.Store;

public static class MessageSql
{
    public const string Selection = "seq, id, role, created_at, body_ciphertext, body_iv, body_tag, attachment_id, subagent_name";

    public const string Claim = $"""
        UPDATE messages
        SET claim_id = $claimId, claimed_at = $now
        WHERE seq = (
            SELECT seq FROM messages
            WHERE session_id = $sessionId AND role = 'user'
              AND delivered_at IS NULL
              AND (claim_id IS NULL OR claimed_at < $leaseCutoff)
            ORDER BY seq ASC
            LIMIT 1
        )
        RETURNING {Selection}
        """;

    public const string Ack = """
        UPDATE messages
        SET delivered_at = $now
        WHERE session_id = $sessionId AND claim_id = $claimId AND delivered_at IS NULL
        RETURNING seq
        """;

    public const string PeekAll = $"SELECT {Selection} FROM messages WHERE session_id = $sessionId ORDER BY seq ASC";

    public const string PeekTail = $"SELECT {Selection} FROM messages WHERE session_id = $sessionId ORDER BY seq DESC LIMIT $limit";

    public const string PeekBefore =
        $"SELECT {Selection} FROM messages WHERE session_id = $sessionId AND seq < $before ORDER BY seq DESC LIMIT $limit";

    public const string PruneBoundary = "SELECT seq FROM messages WHERE session_id = $sessionId ORDER BY seq DESC LIMIT 1 OFFSET $offset";

    public const string PruneDelete = """
        DELETE FROM messages
        WHERE session_id = $sessionId AND seq < $boundary
          AND (role = 'agent' OR delivered_at IS NOT NULL)
        """;
}
