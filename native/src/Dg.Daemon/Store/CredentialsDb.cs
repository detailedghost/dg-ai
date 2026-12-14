using System.Globalization;
using Dg.Core.Files;
using Dg.Daemon.Crypto;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Store;

public sealed record CredentialRow(string Name, string MetaJson, string UpdatedAt);

public sealed record SealedCredentialRow(Envelope Value, string MetaJson, string UpdatedAt);

public sealed record GrantRow(string Prefix, string CreatedAt, string? LastUsedAt);

/// <summary>The credentials.db file: its own STRICT tables and crypto_meta row; the interpreter does all crypto.</summary>
public sealed class CredentialsDb : IDisposable
{
    public const int SchemaVersion = 1;

    private const int SqliteBusy = 5;
    private const int BusyRetryDelayMs = 10;

    private const string CreateSchema = """
        CREATE TABLE crypto_meta (
            id INTEGER PRIMARY KEY CHECK (id = 1),
            format_version INTEGER NOT NULL,
            key_id TEXT NOT NULL,
            key_source TEXT NOT NULL,
            wrapped_data_key BLOB NOT NULL
        ) STRICT;
        CREATE TABLE credentials (
            name TEXT PRIMARY KEY CHECK(length(name) BETWEEN 1 AND 128),
            value_ciphertext BLOB NOT NULL,
            value_iv BLOB NOT NULL CHECK(length(value_iv) = 12),
            value_tag BLOB NOT NULL CHECK(length(value_tag) = 16),
            meta_json TEXT NOT NULL,
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
        ) STRICT;
        CREATE TABLE credential_grants (
            prefix TEXT PRIMARY KEY CHECK(length(prefix) BETWEEN 1 AND 64),
            token_hash TEXT NOT NULL CHECK(length(token_hash) = 64),
            created_at TEXT NOT NULL,
            last_used_at TEXT
        ) STRICT;
        """;

    private readonly SqliteConnection _connection;

    private CredentialsDb(SqliteConnection connection) => _connection = connection;

    public static CredentialsDb Open(string daemonDir, string dbPath, int busyTimeoutMs)
    {
        ArgumentNullException.ThrowIfNull(dbPath);
        PrivateFile.EnsureDirectory(daemonDir);
        CreatePrivate(dbPath);
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWrite,
                Pooling = false,
                DefaultTimeout = Math.Max(1, (busyTimeoutMs + 999) / 1000),
            }.ToString()
        );
        try
        {
            connection.Open();
            var db = new CredentialsDb(connection);
            db.ApplyPragmas(busyTimeoutMs);
            db.Migrate();
            return db;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    public void Dispose() => _connection.Dispose();

    internal CryptoMeta? ReadCryptoMeta()
    {
        using var command = Command("SELECT format_version, key_id, key_source, wrapped_data_key FROM crypto_meta WHERE id = 1");
        using var reader = command.ExecuteReader();
        return reader.Read() ? new CryptoMeta((int)reader.GetInt64(0), reader.GetString(1), reader.GetString(2), (byte[])reader.GetValue(3)) : null;
    }

    internal bool TryInsertCryptoMeta(CryptoMeta meta) =>
        Run(
            "INSERT INTO crypto_meta (id, format_version, key_id, key_source, wrapped_data_key) VALUES (1, $format, $keyId, $source, $wrapped) ON CONFLICT(id) DO NOTHING",
            ("$format", meta.FormatVersion),
            ("$keyId", meta.KeyId),
            ("$source", meta.KeySource),
            ("$wrapped", meta.WrappedDataKey)
        ) == 1;

    internal T InImmediateTransaction<T>(Func<T> work)
    {
        Run("BEGIN IMMEDIATE");
        try
        {
            var result = work();
            Run("COMMIT");
            return result;
        }
        catch
        {
            try
            {
                Run("ROLLBACK");
            }
            catch (SqliteException) { }
            throw;
        }
    }

    internal void Upsert(string name, Envelope value, string metaJson, string at) =>
        Run(
            "INSERT INTO credentials (name, value_ciphertext, value_iv, value_tag, meta_json, created_at, updated_at) VALUES ($name, $ciphertext, $iv, $tag, $meta, $at, $at) ON CONFLICT(name) DO UPDATE SET value_ciphertext = excluded.value_ciphertext, value_iv = excluded.value_iv, value_tag = excluded.value_tag, meta_json = excluded.meta_json, updated_at = excluded.updated_at",
            ("$name", name),
            ("$ciphertext", value.Ciphertext),
            ("$iv", value.Nonce),
            ("$tag", value.Tag),
            ("$meta", metaJson),
            ("$at", at)
        );

    internal SealedCredentialRow? Read(string name)
    {
        using var command = Command("SELECT value_ciphertext, value_iv, value_tag, meta_json, updated_at FROM credentials WHERE name = $name", ("$name", name));
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new SealedCredentialRow(
                new Envelope((byte[])reader.GetValue(0), (byte[])reader.GetValue(1), (byte[])reader.GetValue(2)),
                reader.GetString(3),
                reader.GetString(4)
            )
            : null;
    }

    internal List<CredentialRow> List()
    {
        using var command = Command("SELECT name, meta_json, updated_at FROM credentials ORDER BY name");
        using var reader = command.ExecuteReader();
        var rows = new List<CredentialRow>();
        while (reader.Read())
            rows.Add(new CredentialRow(reader.GetString(0), reader.GetString(1), reader.GetString(2)));
        return rows;
    }

    internal bool Delete(string name) => Run("DELETE FROM credentials WHERE name = $name", ("$name", name)) > 0;

    internal void UpsertGrant(string prefix, string tokenHash, string at) =>
        Run(
            "INSERT INTO credential_grants (prefix, token_hash, created_at, last_used_at) VALUES ($prefix, $hash, $at, NULL) ON CONFLICT(prefix) DO UPDATE SET token_hash = excluded.token_hash, created_at = excluded.created_at, last_used_at = NULL",
            ("$prefix", prefix),
            ("$hash", tokenHash),
            ("$at", at)
        );

    internal string? GrantHash(string prefix)
    {
        using var command = Command("SELECT token_hash FROM credential_grants WHERE prefix = $prefix", ("$prefix", prefix));
        return command.ExecuteScalar() as string;
    }

    internal void TouchGrant(string prefix, string at, string staleBefore) =>
        Run(
            "UPDATE credential_grants SET last_used_at = $at WHERE prefix = $prefix AND (last_used_at IS NULL OR last_used_at < $stale)",
            ("$at", at),
            ("$prefix", prefix),
            ("$stale", staleBefore)
        );

    internal List<GrantRow> ListGrants()
    {
        using var command = Command("SELECT prefix, created_at, last_used_at FROM credential_grants ORDER BY prefix");
        using var reader = command.ExecuteReader();
        var rows = new List<GrantRow>();
        while (reader.Read())
            rows.Add(new GrantRow(reader.GetString(0), reader.GetString(1), reader.IsDBNull(2) ? null : reader.GetString(2)));
        return rows;
    }

    internal bool DeleteGrant(string prefix) => Run("DELETE FROM credential_grants WHERE prefix = $prefix", ("$prefix", prefix)) > 0;

    private static void CreatePrivate(string dbPath)
    {
        if (!File.Exists(dbPath))
        {
            try
            {
                PrivateFile.Create(dbPath, []);
            }
            catch (IOException) when (File.Exists(dbPath)) { }
        }
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(dbPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }

    private void ApplyPragmas(int busyTimeoutMs)
    {
        Run($"PRAGMA busy_timeout = {busyTimeoutMs.ToString(CultureInfo.InvariantCulture)}");
        var deadline = Environment.TickCount64 + busyTimeoutMs;
        for (; ; )
        {
            try
            {
                Scalar("PRAGMA journal_mode = WAL");
                break;
            }
            catch (SqliteException e) when (e.SqliteErrorCode == SqliteBusy && Environment.TickCount64 < deadline)
            {
                Thread.Sleep(BusyRetryDelayMs);
            }
        }
        Run("PRAGMA synchronous = NORMAL");
        Run("PRAGMA foreign_keys = ON");
    }

    private void Migrate()
    {
        var current = UserVersion();
        if (current > SchemaVersion)
            throw new ForwardOnlyVersionException(current, SchemaVersion);
        if (current >= SchemaVersion)
            return;
        InImmediateTransaction(() =>
        {
            if (UserVersion() < SchemaVersion)
            {
                Run(CreateSchema);
                Run($"PRAGMA user_version = {SchemaVersion.ToString(CultureInfo.InvariantCulture)}");
            }
            return 0;
        });
    }

    private int UserVersion() => Convert.ToInt32(Scalar("PRAGMA user_version"), CultureInfo.InvariantCulture);

    private object? Scalar(string sql)
    {
        using var command = Command(sql);
        return command.ExecuteScalar();
    }

    private SqliteCommand Command(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        var command = _connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args)
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }

    private int Run(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        using var command = Command(sql, args);
        return command.ExecuteNonQuery();
    }
}
