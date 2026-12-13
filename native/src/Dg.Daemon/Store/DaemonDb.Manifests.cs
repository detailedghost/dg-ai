using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

internal sealed record RawManifestRow(Envelope Commands, Envelope Subagents);

public sealed partial class DaemonDb
{
    internal void SaveCommandManifest(string sessionId, DateTimeOffset at, Envelope commands, Envelope subagents) =>
        Immediate(() =>
        {
            EnsureSessionRowCore(sessionId, at);
            return Run(
                """
                INSERT INTO command_manifests (
                    session_id, updated_at,
                    commands_ciphertext, commands_iv, commands_tag,
                    subagents_ciphertext, subagents_iv, subagents_tag
                ) VALUES ($sessionId, $updatedAt, $commands, $commandsNonce, $commandsTag, $subagents, $subagentsNonce, $subagentsTag)
                ON CONFLICT(session_id) DO UPDATE SET
                    updated_at = excluded.updated_at,
                    commands_ciphertext = excluded.commands_ciphertext,
                    commands_iv = excluded.commands_iv,
                    commands_tag = excluded.commands_tag,
                    subagents_ciphertext = excluded.subagents_ciphertext,
                    subagents_iv = excluded.subagents_iv,
                    subagents_tag = excluded.subagents_tag
                """,
                ("$sessionId", sessionId),
                ("$updatedAt", Iso(at)),
                ("$commands", commands.Ciphertext),
                ("$commandsNonce", commands.Nonce),
                ("$commandsTag", commands.Tag),
                ("$subagents", subagents.Ciphertext),
                ("$subagentsNonce", subagents.Nonce),
                ("$subagentsTag", subagents.Tag)
            );
        });

    internal RawManifestRow? ReadCommandManifest(string sessionId)
    {
        using var command = Command(
            """
            SELECT commands_ciphertext, commands_iv, commands_tag, subagents_ciphertext, subagents_iv, subagents_tag
            FROM command_manifests WHERE session_id = $sessionId
            """,
            ("$sessionId", sessionId)
        );
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new RawManifestRow(
                new Envelope(Blob(reader, 0), Blob(reader, 1), Blob(reader, 2)),
                new Envelope(Blob(reader, 3), Blob(reader, 4), Blob(reader, 5))
            )
            : null;
    }

    internal Envelope? ReadSubagentNames(string sessionId)
    {
        using var command = Command(
            "SELECT subagents_ciphertext, subagents_iv, subagents_tag FROM command_manifests WHERE session_id = $sessionId",
            ("$sessionId", sessionId)
        );
        using var reader = command.ExecuteReader();
        return reader.Read() ? new Envelope(Blob(reader, 0), Blob(reader, 1), Blob(reader, 2)) : null;
    }
}
