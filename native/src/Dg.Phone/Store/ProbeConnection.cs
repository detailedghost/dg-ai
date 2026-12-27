using Microsoft.Data.Sqlite;
using SQLitePCL;

namespace Dg.Phone.Store;

/// <summary>Opens a database for a read that leaves no file behind, also when a stopped process left a WAL file.</summary>
internal static class ProbeConnection
{
    private const int NoCheckpointOnClose = 1006;

    public static SqliteConnection Open(string realPath, string otherwise, int timeoutSeconds) =>
        HasAbandonedWal(realPath) && OpenAlone(realPath, timeoutSeconds) is { } alone
            ? alone
            : OpenWith(otherwise, SqliteOpenMode.ReadOnly, timeoutSeconds);

    private static bool HasAbandonedWal(string realPath) =>
        new FileInfo(realPath + "-wal") is { Exists: true, Length: > 0 } && !File.Exists(realPath + "-shm");

    private static SqliteConnection? OpenAlone(string realPath, int timeoutSeconds)
    {
        SqliteConnection connection;
        try
        {
            connection = OpenWith(realPath, SqliteOpenMode.ReadWrite, timeoutSeconds);
        }
        catch (SqliteException)
        {
            return null;
        }
        raw.sqlite3_busy_timeout(connection.Handle, 0);
        if (
            raw.sqlite3_db_config(connection.Handle, NoCheckpointOnClose, 1, out _) == raw.SQLITE_OK
            && raw.sqlite3_exec(connection.Handle, "PRAGMA locking_mode = EXCLUSIVE") == raw.SQLITE_OK
            && raw.sqlite3_exec(connection.Handle, "SELECT COUNT(*) FROM sqlite_master") == raw.SQLITE_OK
        )
            return connection;
        connection.Dispose();
        return null;
    }

    private static SqliteConnection OpenWith(string source, SqliteOpenMode mode, int timeoutSeconds)
    {
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder { DataSource = source, Mode = mode, Pooling = false, DefaultTimeout = timeoutSeconds }.ToString()
        );
        try
        {
            connection.Open();
            return connection;
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }
}
