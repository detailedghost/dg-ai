using System.Globalization;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

internal sealed record RawAgentMessageRow(
    long Seq,
    string Id,
    string SenderIdentity,
    string RecipientIdentity,
    string CreatedAt,
    byte[] Ciphertext,
    byte[] Nonce,
    byte[] Tag
);

public sealed partial class DaemonDb
{
    private const string AgentMessageClaimSql = """
        UPDATE agent_messages
        SET claim_id = $claimId, claimed_at = $now
        WHERE seq = (
            SELECT seq FROM agent_messages
            WHERE recipient_identity = $identity AND sender_session_id <> $sessionId
              AND delivered_at IS NULL
              AND (claim_id IS NULL OR claimed_at < $leaseCutoff)
            ORDER BY seq ASC
            LIMIT 1
        )
        RETURNING seq, id, sender_identity, recipient_identity, created_at, body_ciphertext, body_iv, body_tag
        """;

    private const string AgentMessageAckSql = """
        UPDATE agent_messages
        SET delivered_at = $now
        WHERE recipient_identity = $identity AND claim_id = $claimId AND delivered_at IS NULL
        RETURNING seq
        """;

    internal long InsertAgentMessage(string senderSessionId, string senderIdentity, string recipientIdentity, string id, DateTimeOffset at, Envelope body) =>
        Immediate(() =>
        {
            EnsureSessionRowCore(senderSessionId, at);
            using var command = Command(
                """
                INSERT INTO agent_messages (id, sender_session_id, sender_identity, recipient_identity, created_at, body_ciphertext, body_iv, body_tag)
                VALUES ($id, $sender, $senderIdentity, $recipientIdentity, $createdAt, $ciphertext, $nonce, $tag)
                RETURNING seq
                """,
                ("$id", id),
                ("$sender", senderSessionId),
                ("$senderIdentity", senderIdentity),
                ("$recipientIdentity", recipientIdentity),
                ("$createdAt", Iso(at)),
                ("$ciphertext", body.Ciphertext),
                ("$nonce", body.Nonce),
                ("$tag", body.Tag)
            );
            return Convert.ToInt64(command.ExecuteScalar(), CultureInfo.InvariantCulture);
        });

    internal RawAgentMessageRow? ClaimAgentMessage(string identity, string sessionId, string claimId, long nowMs, double leaseCutoff)
    {
        using var command = Command(
            AgentMessageClaimSql,
            ("$claimId", claimId),
            ("$now", nowMs),
            ("$leaseCutoff", leaseCutoff),
            ("$identity", identity),
            ("$sessionId", sessionId)
        );
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new RawAgentMessageRow(
                reader.GetInt64(0),
                reader.GetString(1),
                reader.GetString(2),
                reader.GetString(3),
                reader.GetString(4),
                Blob(reader, 5),
                Blob(reader, 6),
                Blob(reader, 7)
            )
            : null;
    }

    internal bool AckAgentMessage(string identity, string claimId, long nowMs)
    {
        using var command = Command(AgentMessageAckSql, ("$now", nowMs), ("$identity", identity), ("$claimId", claimId));
        using var reader = command.ExecuteReader();
        return reader.Read();
    }

    internal void DropAgentMessageRow(string id, long nowMs) =>
        Run("UPDATE agent_messages SET delivered_at = $now WHERE id = $id", ("$now", nowMs), ("$id", id));

    internal int PruneAgentMessages(DateTimeOffset cutoff) =>
        Run("DELETE FROM agent_messages WHERE created_at < $cutoff", ("$cutoff", Iso(cutoff)));
}
