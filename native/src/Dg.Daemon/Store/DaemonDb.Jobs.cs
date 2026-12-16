using System.Globalization;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Store;

internal sealed record RawJobRow(
    string Id,
    string Label,
    double? IntervalMs,
    string? CronExpr,
    bool Enabled,
    string NextRunAt,
    string? LastRunAt,
    long? LastExitCode,
    string? MovedAt,
    Envelope? LastError
);

internal sealed record CliJobRow(
    string Id,
    string Label,
    double? IntervalMs,
    string? CronExpr,
    bool Enabled,
    string NextRunAt,
    string? LastRunAt,
    string? MovedAt,
    string? RenamedFrom,
    string Cwd,
    string? NotifyIdentity,
    Envelope Argv
);

public sealed partial class DaemonDb
{
    private const string CliJobSelection =
        "id, label, interval_ms, cron_expr, enabled, next_run_at, last_run_at, moved_at, renamed_from, cwd, notify_identity, argv_ciphertext, argv_iv, argv_tag";

    private const string JobRowSelection =
        "id, label, interval_ms, cron_expr, enabled, next_run_at, last_run_at, last_exit_code, moved_at, last_error_ciphertext, last_error_iv, last_error_tag";

    internal RawJobRow? JobByLabel(string label)
    {
        using var command = Command($"SELECT {JobRowSelection} FROM scheduled_jobs WHERE label = $label", ("$label", label));
        using var reader = command.ExecuteReader();
        return reader.Read() ? JobRow(reader) : null;
    }

    internal CliJobRow? CliJobByLabel(string label)
    {
        using var command = Command($"SELECT {CliJobSelection} FROM scheduled_jobs WHERE label = $label", ("$label", label));
        using var reader = command.ExecuteReader();
        return reader.Read() ? CliJob(reader) : null;
    }

    internal List<CliJobRow> UnmovedJobRows()
    {
        using var command = Command($"SELECT {CliJobSelection} FROM scheduled_jobs WHERE moved_at IS NULL ORDER BY created_at ASC, label ASC");
        using var reader = command.ExecuteReader();
        var rows = new List<CliJobRow>();
        while (reader.Read())
            rows.Add(CliJob(reader));
        return rows;
    }

    internal bool DeleteJob(string id) => Run("DELETE FROM scheduled_jobs WHERE id = $id", ("$id", id)) > 0;

    internal RawJobRow? JobById(string id)
    {
        using var command = Command($"SELECT {JobRowSelection} FROM scheduled_jobs WHERE id = $id", ("$id", id));
        using var reader = command.ExecuteReader();
        return reader.Read() ? JobRow(reader) : null;
    }

    internal List<RawJobRow> JobRows()
    {
        using var command = Command($"SELECT {JobRowSelection} FROM scheduled_jobs ORDER BY created_at ASC, label ASC");
        using var reader = command.ExecuteReader();
        var rows = new List<RawJobRow>();
        while (reader.Read())
            rows.Add(JobRow(reader));
        return rows;
    }

    internal void InsertJobState(string id, string label, string cwd, double? intervalMs, string? cronExpr, string nextRunAt, DateTimeOffset at, Envelope argv)
    {
        var now = Iso(at);
        Run(
            """
            INSERT INTO scheduled_jobs (
                id, label, created_at, argv_ciphertext, argv_iv, argv_tag,
                cwd, interval_ms, cron_expr, enabled, notify_identity, next_run_at, moved_at
            ) VALUES ($id, $label, $createdAt, $ciphertext, $nonce, $tag, $cwd, $interval, $cron, 1, NULL, $next, $moved)
            """,
            ("$id", id),
            ("$label", label),
            ("$createdAt", now),
            ("$ciphertext", argv.Ciphertext),
            ("$nonce", argv.Nonce),
            ("$tag", argv.Tag),
            ("$cwd", cwd),
            ("$interval", intervalMs),
            ("$cron", cronExpr),
            ("$next", nextRunAt),
            ("$moved", now)
        );
    }

    internal void SetJobEnabled(string id, bool enabled) =>
        Run("UPDATE scheduled_jobs SET enabled = $enabled WHERE id = $id", ("$enabled", enabled ? 1 : 0), ("$id", id));

    internal void SetJobSchedule(string id, double? intervalMs, string? cronExpr, string nextRunAt) =>
        Run(
            "UPDATE scheduled_jobs SET interval_ms = $interval, cron_expr = $cron, next_run_at = $next WHERE id = $id",
            ("$interval", intervalMs),
            ("$cron", cronExpr),
            ("$next", nextRunAt),
            ("$id", id)
        );

    internal void SetJobNextRun(string id, string nextRunAt) =>
        Run("UPDATE scheduled_jobs SET next_run_at = $next WHERE id = $id", ("$next", nextRunAt), ("$id", id));

    internal void RecordJobRun(string id, DateTimeOffset ranAt, int exitCode, Envelope? error, Envelope? stderr)
    {
        if (Count("SELECT COUNT(*) FROM scheduled_jobs WHERE id = $id", ("$id", id)) == 0)
            throw new InvalidOperationException($"recordJobRun: unknown job {id}");
        Run(
            """
            UPDATE scheduled_jobs
            SET last_run_at = $ranAt, last_exit_code = $exit,
                last_error_ciphertext = $errorCiphertext, last_error_iv = $errorNonce, last_error_tag = $errorTag,
                last_stderr_ciphertext = $stderrCiphertext, last_stderr_iv = $stderrNonce, last_stderr_tag = $stderrTag
            WHERE id = $id
            """,
            ("$ranAt", Iso(ranAt)),
            ("$exit", exitCode),
            ("$errorCiphertext", error?.Ciphertext),
            ("$errorNonce", error?.Nonce),
            ("$errorTag", error?.Tag),
            ("$stderrCiphertext", stderr?.Ciphertext),
            ("$stderrNonce", stderr?.Nonce),
            ("$stderrTag", stderr?.Tag),
            ("$id", id)
        );
    }

    private static CliJobRow CliJob(Microsoft.Data.Sqlite.SqliteDataReader reader) =>
        new(
            reader.GetString(0),
            reader.GetString(1),
            reader.IsDBNull(2) ? null : Convert.ToDouble(reader.GetValue(2), CultureInfo.InvariantCulture),
            Text(reader, 3),
            reader.GetInt64(4) == 1,
            reader.GetString(5),
            Text(reader, 6),
            Text(reader, 7),
            Text(reader, 8),
            reader.GetString(9),
            Text(reader, 10),
            new Envelope(Blob(reader, 11), Blob(reader, 12), Blob(reader, 13))
        );

    private static RawJobRow JobRow(Microsoft.Data.Sqlite.SqliteDataReader reader) =>
        new(
            reader.GetString(0),
            reader.GetString(1),
            reader.IsDBNull(2) ? null : Convert.ToDouble(reader.GetValue(2), CultureInfo.InvariantCulture),
            Text(reader, 3),
            reader.GetInt64(4) == 1,
            reader.GetString(5),
            Text(reader, 6),
            Integer(reader, 7),
            Text(reader, 8),
            reader.IsDBNull(9) ? null : new Envelope(Blob(reader, 9), Blob(reader, 10), Blob(reader, 11))
        );
}
