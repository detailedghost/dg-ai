using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store.Schema;

internal static class PhoneSchema
{
    public const long Latest = 10;

    private const int BusyTimeoutMs = 5000;
    private const int SqliteBusy = 5;
    private const UnixFileMode PrivateFile = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    private const UnixFileMode PrivateDir = PrivateFile | UnixFileMode.UserExecute;

    public static ASchemaOutcome Migrate(
        string dbPath,
        string dir,
        Action<long>? afterStep = null
    )
    {
        ArgumentNullException.ThrowIfNull(dbPath);
        ArgumentNullException.ThrowIfNull(dir);
        EnsurePrivate(dbPath, dir);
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
            var from = Scalar(connection, "PRAGMA user_version");
            if (from > Latest)
            {
                connection.Dispose();
                return new NewerSchema(from);
            }
            ApplyPragmas(connection);
            var ran = 0;
            for (var version = 1L; version <= Latest; version++)
            {
                if (version <= Scalar(connection, "PRAGMA user_version"))
                    continue;
                if (RunStep(connection, version))
                    ran++;
                afterStep?.Invoke(version);
            }
            return new Migrated(connection, from, ran);
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private static bool RunStep(SqliteConnection connection, long version)
    {
        Exec(connection, "BEGIN IMMEDIATE");
        try
        {
            if (version <= Scalar(connection, "PRAGMA user_version"))
            {
                Exec(connection, "COMMIT");
                return false;
            }
            SchemaSteps.Run(connection, version);
            Exec(connection, $"PRAGMA user_version = {version}");
            Exec(connection, "COMMIT");
            return true;
        }
        catch
        {
            try
            {
                Exec(connection, "ROLLBACK");
            }
            catch (SqliteException) { }
            throw;
        }
    }

    private static void EnsurePrivate(string dbPath, string dir)
    {
        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(dir);
            using var created = File.Open(dbPath, FileMode.OpenOrCreate);
            return;
        }
        Directory.CreateDirectory(dir, PrivateDir);
        File.SetUnixFileMode(dir, PrivateDir);
        using (
            File.Open(
                dbPath,
                new FileStreamOptions
                {
                    Mode = FileMode.OpenOrCreate,
                    Access = FileAccess.ReadWrite,
                    UnixCreateMode = PrivateFile,
                }
            )
        ) { }
        File.SetUnixFileMode(dbPath, PrivateFile);
    }

    private static void ApplyPragmas(SqliteConnection connection)
    {
        Scalar(connection, $"PRAGMA busy_timeout = {BusyTimeoutMs}");
        var deadline = Environment.TickCount64 + BusyTimeoutMs;
        for (; ; )
        {
            try
            {
                Scalar(connection, "PRAGMA journal_mode = WAL");
                break;
            }
            catch (SqliteException e)
                when (e.SqliteErrorCode == SqliteBusy && Environment.TickCount64 < deadline)
            {
                Thread.Sleep(10);
            }
        }
        Scalar(connection, "PRAGMA synchronous = NORMAL");
        Scalar(connection, "PRAGMA foreign_keys = ON");
        Scalar(connection, "PRAGMA secure_delete = ON");
    }

    internal static long Scalar(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        return command.ExecuteScalar() is long value ? value : 0;
    }

    internal static void Exec(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }
}
