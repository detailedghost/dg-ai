using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

public sealed partial class DaemonDb
{
    internal long InsertCommandInvocation(string sessionId, string id, DateTimeOffset at, Envelope argv, Envelope stdout, Envelope stderr, bool truncated, string label) =>
        Immediate(() =>
        {
            EnsureSessionRowCore(sessionId, at);
            using var command = Command(
                """
                INSERT INTO command_invocations (
                    id, session_id, created_at,
                    argv_ciphertext, argv_iv, argv_tag,
                    stdout_ciphertext, stdout_iv, stdout_tag,
                    stderr_ciphertext, stderr_iv, stderr_tag,
                    truncated, label
                ) VALUES ($id, $sessionId, $createdAt, $argv, $argvIv, $argvTag, $stdout, $stdoutIv, $stdoutTag, $stderr, $stderrIv, $stderrTag, $truncated, $label)
                RETURNING seq
                """,
                ("$id", id),
                ("$sessionId", sessionId),
                ("$createdAt", Iso(at)),
                ("$argv", argv.Ciphertext),
                ("$argvIv", argv.Nonce),
                ("$argvTag", argv.Tag),
                ("$stdout", stdout.Ciphertext),
                ("$stdoutIv", stdout.Nonce),
                ("$stdoutTag", stdout.Tag),
                ("$stderr", stderr.Ciphertext),
                ("$stderrIv", stderr.Nonce),
                ("$stderrTag", stderr.Tag),
                ("$truncated", truncated ? 1L : 0L),
                ("$label", label)
            );
            return (long)command.ExecuteScalar()!;
        });

    internal void UpdateCommandInvocationResult(long seq, Envelope stdout, Envelope stderr, bool truncated) =>
        Run(
            """
            UPDATE command_invocations
            SET stdout_ciphertext = $stdout, stdout_iv = $stdoutIv, stdout_tag = $stdoutTag,
                stderr_ciphertext = $stderr, stderr_iv = $stderrIv, stderr_tag = $stderrTag,
                truncated = $truncated
            WHERE seq = $seq
            """,
            ("$stdout", stdout.Ciphertext),
            ("$stdoutIv", stdout.Nonce),
            ("$stdoutTag", stdout.Tag),
            ("$stderr", stderr.Ciphertext),
            ("$stderrIv", stderr.Nonce),
            ("$stderrTag", stderr.Tag),
            ("$truncated", truncated ? 1L : 0L),
            ("$seq", seq)
        );
}
