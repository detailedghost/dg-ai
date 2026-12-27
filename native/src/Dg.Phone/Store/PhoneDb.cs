using System.Runtime.CompilerServices;
using Dg.Core.Paths;
using Microsoft.Data.Sqlite;
using SQLitePCL;

namespace Dg.Phone.Store;

public sealed partial class PhoneDb : IDisposable
{
    public const long SchemaVersion = 10;
    public const long MessageTtlSeconds = 7 * 24 * 60 * 60;
    public const long LookbackSeconds = 2 * 24 * 60 * 60;
    public const long PhiTtlSeconds = 24 * 60 * 60;
    public const string SystemSender = "phone";
    public const string OutboxDir = "outbox";
    public const string VaultDir = "vault";
    public const string FilesDir = "files";

    private const int BusyTimeoutMs = 5000;
    private const int SqliteBusy = 5;

    private readonly SqliteConnection _connection;
    private readonly TimeProvider _time;
    private readonly string _dir;
    private int _depth;
    private readonly List<MessageInserted> _inserted = [];

    private PhoneDb(SqliteConnection connection, TimeProvider time, string dir)
    {
        _connection = connection;
        _time = time;
        _dir = dir;
    }

    internal SqliteConnection Connection => _connection;

    public long Now => _time.GetUtcNow().ToUnixTimeSeconds();

    public static string PathIn(DgPaths paths) => Path.Join(paths.PhoneRoot, "phone.db");

    public static AOpenOutcome Open(DgPaths paths, TimeProvider time, bool prune = true)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return OpenAt(PathIn(paths), paths.PhoneRoot, time, prune);
    }

    public static AOpenOutcome OpenAt(string dbPath, string dir, TimeProvider time, bool prune = true)
    {
        ArgumentNullException.ThrowIfNull(dbPath);
        ArgumentNullException.ThrowIfNull(dir);
        ArgumentNullException.ThrowIfNull(time);
        if (!File.Exists(dbPath))
            return new NotNative($"{dbPath} does not exist");
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWrite,
                Pooling = false,
                DefaultTimeout = BusyTimeoutMs / 1000,
            }.ToString()
        );
        try
        {
            connection.Open();
            var version = ScalarLong(connection, "PRAGMA user_version");
            if (version != SchemaVersion)
            {
                connection.Dispose();
                return new NotNative(
                    $"phone.db is at user_version {version}, this build writes {SchemaVersion}"
                );
            }
            ApplyPragmas(connection);
            Restrict(dbPath, dir);
            var db = new PhoneDb(connection, time, dir);
            if (prune)
                db.PruneMessages();
            return new Opened(db);
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    public void Dispose() => _connection.Dispose();

    [MethodImpl(MethodImplOptions.Synchronized)]
    public T Transaction<T>(Func<T> work, TimeSpan? lockWait = null)
    {
        ArgumentNullException.ThrowIfNull(work);
        if (_depth == 0)
        {
            Begin(lockWait);
            _depth = 1;
            try
            {
                var result = work();
                Run("COMMIT");
                _depth = 0;
                FlushInserted();
                return result;
            }
            catch
            {
                Rollback("ROLLBACK");
                _inserted.Clear();
                throw;
            }
            finally
            {
                _depth = 0;
            }
        }
        var savepoint = $"phone_sp_{_depth}";
        var insertedBefore = _inserted.Count;
        Run($"SAVEPOINT {savepoint}");
        _depth++;
        try
        {
            var result = work();
            Run($"RELEASE {savepoint}");
            return result;
        }
        catch
        {
            Rollback($"ROLLBACK TO {savepoint}");
            Rollback($"RELEASE {savepoint}");
            _inserted.RemoveRange(insertedBefore, _inserted.Count - insertedBefore);
            throw;
        }
        finally
        {
            _depth--;
        }
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public void Transaction(Action work)
    {
        ArgumentNullException.ThrowIfNull(work);
        Transaction(() =>
        {
            work();
            return true;
        });
    }

    private void Begin(TimeSpan? lockWait)
    {
        if (lockWait is not { } wait)
        {
            Run("BEGIN IMMEDIATE");
            return;
        }
        raw.sqlite3_busy_timeout(_connection.Handle, (int)wait.TotalMilliseconds);
        try
        {
            SqliteException.ThrowExceptionForRC(raw.sqlite3_exec(_connection.Handle, "BEGIN IMMEDIATE"), _connection.Handle);
        }
        finally
        {
            raw.sqlite3_busy_timeout(_connection.Handle, BusyTimeoutMs);
        }
    }

    private static void ApplyPragmas(SqliteConnection connection)
    {
        ScalarLong(connection, $"PRAGMA busy_timeout = {BusyTimeoutMs}");
        var deadline = Environment.TickCount64 + BusyTimeoutMs;
        for (; ; )
        {
            try
            {
                using var wal = connection.CreateCommand();
                wal.CommandText = "PRAGMA journal_mode = WAL";
                wal.ExecuteScalar();
                break;
            }
            catch (SqliteException e)
                when (e.SqliteErrorCode == SqliteBusy && Environment.TickCount64 < deadline)
            {
                Thread.Sleep(10);
            }
        }
        ScalarLong(connection, "PRAGMA synchronous = NORMAL");
        ScalarLong(connection, "PRAGMA foreign_keys = ON");
        ScalarLong(connection, "PRAGMA secure_delete = ON");
    }

    private static void Restrict(string dbPath, string dir)
    {
        if (OperatingSystem.IsWindows())
            return;
        File.SetUnixFileMode(dbPath, UnixFileMode.UserRead | UnixFileMode.UserWrite);
        File.SetUnixFileMode(
            dir,
            UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute
        );
    }

    private static long ScalarLong(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        return command.ExecuteScalar() is long value ? value : 0;
    }

    private SqliteCommand Command(
        string sql,
        params ReadOnlySpan<(string Name, object? Value)> args
    )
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

    private long Count(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        using var command = Command(sql, args);
        return command.ExecuteScalar() is long value ? value : 0;
    }

    private bool Exists(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        using var command = Command(sql, args);
        using var reader = command.ExecuteReader();
        return reader.Read();
    }

    private void Rollback(string sql)
    {
        try
        {
            Run(sql);
        }
        catch (SqliteException) { }
    }

    private static string? NullableString(SqliteDataReader reader, int ordinal) =>
        reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);

    private static long? NullableLong(SqliteDataReader reader, int ordinal) =>
        reader.IsDBNull(ordinal) ? null : reader.GetInt64(ordinal);
}
