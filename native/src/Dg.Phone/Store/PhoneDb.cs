using System.Runtime.CompilerServices;
using Dg.Core.Paths;
using Dg.Phone.Store.Schema;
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
        switch (PhoneSchema.Migrate(dbPath, dir))
        {
            case Migrated migrated:
                try
                {
                    var db = new PhoneDb(migrated.Connection, time, dir);
                    if (prune)
                        db.PruneMessages();
                    return new Opened(db);
                }
                catch
                {
                    migrated.Connection.Dispose();
                    throw;
                }
            case NewerSchema newer:
                return new NotNative(newer.Message);
            default:
                throw new InvalidOperationException("unknown schema outcome");
        }
    }

    [MethodImpl(MethodImplOptions.Synchronized)]
    public bool CheckpointTruncate(bool wait = true)
    {
        if (!wait)
            return WithoutWaiting(static handle =>
                raw.sqlite3_wal_checkpoint_v2(handle, "main", raw.SQLITE_CHECKPOINT_TRUNCATE, out _, out _) == raw.SQLITE_OK
            );
        try
        {
            using var command = Command("PRAGMA wal_checkpoint(TRUNCATE)");
            using var reader = command.ExecuteReader();
            return reader.Read() && reader.GetInt64(0) == 0;
        }
        catch (SqliteException)
        {
            return false;
        }
    }

    private bool WithoutWaiting(Func<sqlite3, bool> work)
    {
        using var read = Command("PRAGMA busy_timeout");
        var timeout = Convert.ToInt32(read.ExecuteScalar(), System.Globalization.CultureInfo.InvariantCulture);
        raw.sqlite3_busy_timeout(_connection.Handle, 0);
        try
        {
            return work(_connection.Handle!);
        }
        finally
        {
            raw.sqlite3_busy_timeout(_connection.Handle, timeout);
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
            raw.sqlite3_busy_timeout(_connection.Handle, PhoneSchema.BusyTimeoutMs);
        }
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
