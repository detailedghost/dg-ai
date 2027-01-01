using Microsoft.Data.Sqlite;
using SQLitePCL;

namespace Dg.Phone.Vault;

internal sealed record LockMoveSeams(Action? BeforeMove = null, Action? AfterMove = null);

/// <summary>An exclusive SQLite lock on one file, which the system drops when this process ends.</summary>
internal sealed class LockGuard : IDisposable
{
    private const UnixFileMode PrivateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;

    private readonly SqliteConnection _connection;

    private LockGuard(SqliteConnection connection) => _connection = connection;

    public static LockGuard? TryAcquire(string path)
    {
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder { DataSource = path, Mode = SqliteOpenMode.ReadWriteCreate, Pooling = false }.ToString()
        );
        var held = false;
        try
        {
            connection.Open();
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(path, PrivateMode);
            raw.sqlite3_busy_timeout(connection.Handle, 0);
            var code = raw.sqlite3_exec(connection.Handle, "BEGIN EXCLUSIVE");
            held = code == raw.SQLITE_OK;
            if (!held && code != raw.SQLITE_BUSY)
                throw new IOException($"cannot lock {path}: {raw.sqlite3_errmsg(connection.Handle).utf8_to_string()}");
            return held ? new LockGuard(connection) : null;
        }
        finally
        {
            if (!held)
                connection.Dispose();
        }
    }

    public void Dispose()
    {
        if (_connection.State == System.Data.ConnectionState.Open)
            raw.sqlite3_exec(_connection.Handle, "ROLLBACK");
        _connection.Dispose();
    }
}
