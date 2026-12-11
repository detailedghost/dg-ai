using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public sealed partial class DaemonDb
{
    private const string LoadSessionsSql = """
        SELECT id, workset, role, cwd, agent_identity, friendly_name,
            cli_attached, created_at_ms, last_activity_at,
            cli_quiet_since, cli_detached_at, closed_at,
            token_ciphertext, token_iv, token_tag
         FROM sessions
         WHERE state = 'active' AND token_ciphertext IS NOT NULL
        """;

    private const string SaveSessionSql = """
        INSERT INTO sessions (
            id, workset, role, created_at, cwd, agent_identity, friendly_name, state,
            cli_attached, created_at_ms, last_activity_at,
            cli_quiet_since, cli_detached_at, closed_at,
            token_ciphertext, token_iv, token_tag
        ) VALUES ($id, $workset, $role, $createdAt, $cwd, $agentIdentity, $friendlyName, $state,
            $cliAttached, $createdAtMs, $lastActivityAt,
            $cliQuietSince, $cliDetachedAt, $closedAt,
            $ciphertext, $nonce, $tag)
        ON CONFLICT(id) DO UPDATE SET
            workset = excluded.workset,
            role = excluded.role,
            cwd = excluded.cwd,
            agent_identity = excluded.agent_identity,
            friendly_name = COALESCE(excluded.friendly_name, sessions.friendly_name),
            state = excluded.state,
            cli_attached = excluded.cli_attached,
            created_at_ms = excluded.created_at_ms,
            last_activity_at = excluded.last_activity_at,
            cli_quiet_since = excluded.cli_quiet_since,
            cli_detached_at = excluded.cli_detached_at,
            closed_at = excluded.closed_at,
            token_ciphertext = excluded.token_ciphertext,
            token_iv = excluded.token_iv,
            token_tag = excluded.token_tag
        """;

    private const string ArchiveInsertSql = """
        INSERT INTO archived_sessions (
            id, workset, role, cwd, agent_identity, reason, created_at,
            archived_at, last_activity_at, closed_at
        ) VALUES ($id, $workset, $role, $cwd, $agentIdentity, $reason, $createdAt,
            $archivedAt, $lastActivityAt, $closedAt)
        ON CONFLICT(id) DO UPDATE SET
            reason = excluded.reason,
            archived_at = excluded.archived_at,
            last_activity_at = excluded.last_activity_at,
            closed_at = excluded.closed_at
        """;

    private const string ArchiveSessionSql = """
        UPDATE sessions SET
            state = 'archived',
            cli_attached = 0,
            token_ciphertext = NULL,
            token_iv = NULL,
            token_tag = NULL,
            closed_at = $closedAt
         WHERE id = $id
        """;

    public void EnsureSessionRow(string sessionId, DateTimeOffset at) => EnsureSessionRowCore(sessionId, at);

    internal void SaveSession(PersistedSession session, Envelope token) =>
        Immediate(() =>
        {
            Run(
                SaveSessionSql,
                ("$id", session.SessionId),
                ("$workset", session.Workset),
                ("$role", session.Role),
                ("$createdAt", Iso(DateTimeOffset.FromUnixTimeMilliseconds(session.CreatedAt))),
                ("$cwd", session.Cwd),
                ("$agentIdentity", session.AgentIdentity),
                ("$friendlyName", session.FriendlyName),
                ("$state", session.State),
                ("$cliAttached", session.CliAttached ? 1 : 0),
                ("$createdAtMs", session.CreatedAt),
                ("$lastActivityAt", session.LastActivityAt),
                ("$cliQuietSince", session.CliQuietSince),
                ("$cliDetachedAt", session.CliDetachedAt),
                ("$closedAt", session.ClosedAt),
                ("$ciphertext", token.Ciphertext),
                ("$nonce", token.Nonce),
                ("$tag", token.Tag)
            );
            return 0;
        });

    internal List<RawSessionRow> LoadSessionRows()
    {
        var rows = new List<RawSessionRow>();
        using var command = Command(LoadSessionsSql);
        using var reader = command.ExecuteReader();
        while (reader.Read())
        {
            if (reader.IsDBNull(12) || reader.IsDBNull(13) || reader.IsDBNull(14))
                continue;
            try
            {
                rows.Add(
                    new RawSessionRow(
                        reader.GetString(0),
                        Text(reader, 1),
                        Text(reader, 2),
                        Text(reader, 3),
                        Text(reader, 4),
                        Text(reader, 5),
                        reader.GetInt64(6),
                        Integer(reader, 7),
                        Integer(reader, 8),
                        Integer(reader, 9),
                        Integer(reader, 10),
                        Integer(reader, 11),
                        Blob(reader, 12),
                        Blob(reader, 13),
                        Blob(reader, 14)
                    )
                );
            }
            catch (Exception ex) when (ex is InvalidCastException or FormatException)
            {
                continue;
            }
        }
        return rows;
    }

    internal void ArchiveSession(PersistedSession session, string reason, long archivedAt) =>
        Immediate(() =>
        {
            var closedAt = session.ClosedAt ?? archivedAt;
            Run(
                ArchiveInsertSql,
                ("$id", session.SessionId),
                ("$workset", session.Workset),
                ("$role", session.Role),
                ("$cwd", session.Cwd),
                ("$agentIdentity", session.AgentIdentity),
                ("$reason", reason),
                ("$createdAt", Iso(DateTimeOffset.FromUnixTimeMilliseconds(session.CreatedAt))),
                ("$archivedAt", archivedAt),
                ("$lastActivityAt", session.LastActivityAt),
                ("$closedAt", closedAt)
            );
            Run(ArchiveSessionSql, ("$closedAt", closedAt), ("$id", session.SessionId));
            return 0;
        });

    internal ArchivePruneCounts PruneArchive(long nowMs, int maxRows, long ttlMs) =>
        Immediate(() =>
        {
            var rows = new List<(string Id, long ArchivedAt)>();
            using (var command = Command("SELECT id, archived_at FROM archived_sessions"))
            using (var reader = command.ExecuteReader())
            {
                while (reader.Read())
                    rows.Add((reader.GetString(0), reader.GetInt64(1)));
            }
            var ids = ArchiveRetention.IdsToDrop(rows, nowMs, maxRows, ttlMs);
            if (ids.Count == 0)
                return new ArchivePruneCounts(0, 0);
            var messages = DeleteSessionRows("messages", "session_id", ids);
            DeleteSessionRows("agent_messages", "sender_session_id", ids);
            DeleteSessionRows("status_events", "session_id", ids);
            DeleteSessionRows("assets", "session_id", ids);
            DeleteSessionRows("command_invocations", "session_id", ids);
            DeleteSessionRows("command_manifests", "session_id", ids);
            var sessions = DeleteSessionRows("sessions", "id", ids);
            DeleteSessionRows("archived_sessions", "id", ids);
            return new ArchivePruneCounts(sessions, messages);
        });

    internal long WalPageCount()
    {
        try
        {
            var wal = new FileInfo(FilePath + "-wal");
            if (!wal.Exists)
                return 0;
            var page = QueryPragma("page_size");
            return page <= 0 ? 0 : wal.Length / page;
        }
        catch (IOException)
        {
            return 0;
        }
    }

    internal void CheckpointPassive() => Count("PRAGMA wal_checkpoint(PASSIVE)");

    private void EnsureSessionRowCore(string sessionId, DateTimeOffset at) =>
        Run(
            "INSERT INTO sessions (id, created_at) VALUES ($id, $createdAt) ON CONFLICT(id) DO NOTHING",
            ("$id", sessionId),
            ("$createdAt", Iso(at))
        );

    private int DeleteSessionRows(string table, string column, List<string> ids)
    {
        using var command = _connection.CreateCommand();
        var names = new string[ids.Count];
        for (var i = 0; i < ids.Count; i++)
        {
            names[i] = $"$i{i}";
            command.Parameters.AddWithValue(names[i], ids[i]);
        }
        command.CommandText = $"DELETE FROM {table} WHERE {column} IN ({string.Join(", ", names)})";
        return command.ExecuteNonQuery();
    }
}
