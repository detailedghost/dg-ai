using System.Globalization;
using Dg.Daemon.Credentials;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.DgDb;

/// <summary>Read-side handle on <c>dg.db</c>: it never creates the file and never writes <c>schema_migrations</c> or <c>core_meta</c>.</summary>
public sealed class DgDb : IDisposable
{
    public const int BusyTimeoutMs = 5000;
    public const int CoreVersion = 1;
    public const string CoreDomain = "core";

    private const int SqliteBusy = 5;
    private const int BusyRetryDelayMs = 10;
    private const string DekWrappedKey = "dek_wrapped";

    private readonly SqliteConnection _connection;

    private DgDb(SqliteConnection connection) => _connection = connection;

    public static ADgDbOpenOutcome Open(string path, IReadOnlyList<DgDbDomain> domains)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        ArgumentNullException.ThrowIfNull(domains);
        if (!Exists(path))
            return new DgDbAbsent();
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        var connection = Connect(path, SqliteOpenMode.ReadWrite);
        try
        {
            connection.Open();
            Pragma(connection, $"PRAGMA busy_timeout = {BusyTimeoutMs.ToString(CultureInfo.InvariantCulture)}");
            if (!HasCoreMeta(connection))
            {
                connection.Dispose();
                return new DgDbAbsent();
            }
            var db = new DgDb(connection);
            db.Guard(domains);
            ApplyPragmas(connection);
            return new DgDbOpened(db);
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    /// <summary>True only when <c>core_meta</c> holds the integer 1 under the key; writes nothing.</summary>
    public static bool IsFlagSet(string path, string key)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        ArgumentException.ThrowIfNullOrEmpty(key);
        if (!Exists(path))
            return false;
        using var connection = Connect(path, SqliteOpenMode.ReadWrite);
        connection.Open();
        Pragma(connection, $"PRAGMA busy_timeout = {BusyTimeoutMs.ToString(CultureInfo.InvariantCulture)}");
        if (!HasCoreMeta(connection))
            return false;
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT 1 FROM core_meta WHERE key = $key AND typeof(value) = 'integer' AND value = 1";
        command.Parameters.AddWithValue("$key", key);
        return command.ExecuteScalar() is not null;
    }

    public void Dispose() => _connection.Dispose();

    public long DomainVersion(string domain)
    {
        using var command = Command("SELECT version FROM schema_migrations WHERE domain = $domain", ("$domain", domain));
        return command.ExecuteScalar() is long version ? version : 0;
    }

    public ADgDbMeta? ReadMeta(string key)
    {
        using var command = Command("SELECT value FROM core_meta WHERE key = $key", ("$key", key));
        var value = command.ExecuteScalar();
        return value switch
        {
            null or DBNull => null,
            byte[] bytes => new DgDbBlob(bytes),
            string text when key == DekWrappedKey => throw new InvalidDataException($"dg.db core_meta \"{key}\" is not a blob"),
            string text => new DgDbText(text),
            _ => throw new InvalidDataException($"dg.db core_meta \"{key}\" holds an unsupported type"),
        };
    }

    internal string QueryPragma(string name)
    {
        if (name is not ("journal_mode" or "busy_timeout" or "synchronous" or "foreign_keys"))
            throw new ArgumentException($"pragma {name} is not queryable", nameof(name));
        using var command = Command($"PRAGMA {name}");
        return Convert.ToString(command.ExecuteScalar(), CultureInfo.InvariantCulture) ?? "";
    }

    internal SqliteConnection Connection => _connection;

    private static bool Exists(string path)
    {
        if (!File.Exists(path) && !Directory.Exists(path))
            return false;
        if (!RegularFile.Is(path))
            throw new IOException($"dg.db path {path} is not a regular file");
        return true;
    }

    private static SqliteConnection Connect(string path, SqliteOpenMode mode) =>
        new(
            new SqliteConnectionStringBuilder
            {
                DataSource = path,
                Mode = mode,
                Pooling = false,
                DefaultTimeout = Math.Max(1, (BusyTimeoutMs + 999) / 1000),
            }.ToString()
        );

    private void Guard(IReadOnlyList<DgDbDomain> domains)
    {
        Check(CoreDomain, CoreVersion);
        foreach (var domain in domains)
            Check(domain.Name, domain.Version);

        void Check(string name, int supported)
        {
            var recorded = DomainVersion(name);
            if (recorded > supported)
                throw new DgDbForwardOnlyException(name, recorded, supported);
        }
    }

    private static bool HasCoreMeta(SqliteConnection connection)
    {
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = 'core_meta'";
        return command.ExecuteScalar() is not null;
    }

    private static void ApplyPragmas(SqliteConnection connection)
    {
        var deadline = Environment.TickCount64 + BusyTimeoutMs;
        for (; ; )
        {
            try
            {
                Pragma(connection, "PRAGMA journal_mode = WAL");
                break;
            }
            catch (SqliteException e) when (e.SqliteErrorCode == SqliteBusy && Environment.TickCount64 < deadline)
            {
                Thread.Sleep(BusyRetryDelayMs);
            }
        }
        Pragma(connection, "PRAGMA synchronous = NORMAL");
        Pragma(connection, "PRAGMA foreign_keys = ON");
    }

    private static void Pragma(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteScalar();
    }

    private SqliteCommand Command(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        var command = _connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args)
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        return command;
    }
}
