using Microsoft.Data.Sqlite;

namespace Dg.Phone.Store.Schema;

internal static class PhoneSchema
{
    public const long Latest = 10;

    private const FileShare Share = FileShare.ReadWrite | FileShare.Delete;
    internal const int BusyTimeoutMs = 5000;
    private const int SqliteBusy = 5;
    private const int ProbeRetryMs = 500;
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
        if (Present(RealPath(dbPath)) && ProbeVersion(dbPath) is > Latest and var newer)
            return new NewerSchema(newer);
        EnsurePrivate(dbPath, dir);
        var from = ProbeVersion(dbPath);
        if (from > Latest)
            return new NewerSchema(from);
        afterStep?.Invoke(0);
        var connection = new SqliteConnection(ConnectionString(dbPath, SqliteOpenMode.ReadWrite));
        try
        {
            connection.Open();
            var opened = Scalar(connection, "PRAGMA user_version");
            if (opened > Latest)
            {
                connection.Dispose();
                return new NewerSchema(opened);
            }
            ApplyPragmas(connection);
            var ran = 0;
            for (var version = 1L; version <= Latest; version++)
            {
                var seen = Scalar(connection, "PRAGMA user_version");
                if (seen > Latest)
                {
                    connection.Dispose();
                    return new NewerSchema(seen);
                }
                if (version <= seen)
                    continue;
                var step = RunStep(connection, version);
                if (step > Latest)
                {
                    connection.Dispose();
                    return new NewerSchema(step);
                }
                if (step == Ran)
                    ran++;
                afterStep?.Invoke(version);
            }
            var last = Scalar(connection, "PRAGMA user_version");
            if (last > Latest)
            {
                connection.Dispose();
                return new NewerSchema(last);
            }
            return new Migrated(connection, from, ran);
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    private const long Ran = 0;
    private const long Skipped = -1;

    private static string ConnectionString(string dbPath, SqliteOpenMode mode) =>
        new SqliteConnectionStringBuilder
        {
            DataSource = dbPath,
            Mode = mode,
            Pooling = false,
            DefaultTimeout = BusyTimeoutMs / 1000,
        }.ToString();

    private static string RealPath(string dbPath)
    {
        var info = new FileInfo(dbPath);
        return info.LinkTarget is null ? dbPath : info.ResolveLinkTarget(returnFinalTarget: true)?.FullName ?? dbPath;
    }

    internal static string ImmutableUri(string fullPath, bool windows)
    {
        var path = windows ? fullPath.Replace('\\', '/') : fullPath;
        var escaped = path.Replace("%", "%25", StringComparison.Ordinal)
            .Replace("?", "%3f", StringComparison.Ordinal)
            .Replace("#", "%23", StringComparison.Ordinal);
        var prefix = !windows ? "file:" : escaped.StartsWith("//", StringComparison.Ordinal) ? "file://" : "file:///";
        return $"{prefix}{escaped}?immutable=1";
    }

    private static bool Present(string dbPath)
    {
        if (File.Exists(dbPath))
            return true;
        try
        {
            File.GetAttributes(dbPath);
        }
        catch (Exception e) when (e is FileNotFoundException or DirectoryNotFoundException) { }
        return false;
    }

    internal static long ProbeVersion(string dbPath)
    {
        var deadline = Environment.TickCount64 + ProbeRetryMs;
        for (; ; )
        {
            try
            {
                return ReadVersion(dbPath);
            }
            catch (SqliteException) when (Environment.TickCount64 < deadline)
            {
                Thread.Sleep(10);
            }
        }
    }

    private static long ReadVersion(string dbPath)
    {
        var real = new FileInfo(dbPath).ResolveLinkTarget(returnFinalTarget: true)?.FullName ?? dbPath;
        var sidecars = File.Exists(real + "-wal") || File.Exists(real + "-shm");
        var source = sidecars ? real : ImmutableUri(Path.GetFullPath(real), OperatingSystem.IsWindows());
        using var probe = new SqliteConnection(
            new SqliteConnectionStringBuilder
            {
                DataSource = source,
                Mode = SqliteOpenMode.ReadOnly,
                Pooling = false,
                DefaultTimeout = BusyTimeoutMs / 1000,
            }.ToString()
        );
        probe.Open();
        return Scalar(probe, "PRAGMA user_version");
    }

    private static long RunStep(SqliteConnection connection, long version)
    {
        Exec(connection, "BEGIN IMMEDIATE");
        try
        {
            var seen = Scalar(connection, "PRAGMA user_version");
            if (seen > Latest || version <= seen)
            {
                Exec(connection, "COMMIT");
                return seen > Latest ? seen : Skipped;
            }
            SchemaSteps.Run(connection, version);
            Exec(connection, $"PRAGMA user_version = {version}");
            Exec(connection, "COMMIT");
            return Ran;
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

    internal static void EnsurePrivate(string dbPath, string dir)
    {
        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(dir);
            CreateIfMissing(dbPath);
            return;
        }
        CreatePrivateDirectory(dir);
        File.SetUnixFileMode(dir, PrivateDir);
        var real = RealPath(dbPath);
        CreateIfMissing(real);
        File.SetUnixFileMode(real, PrivateFile);
    }

    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    private static void CreatePrivateDirectory(string dir)
    {
        var full = Path.GetFullPath(dir);
        if (Directory.Exists(full))
            return;
        if (Path.GetDirectoryName(full) is { } parent)
            CreatePrivateDirectory(parent);
        Directory.CreateDirectory(full, PrivateDir);
    }

    private static void CreateIfMissing(string dbPath)
    {
        if (File.Exists(dbPath))
            return;
        try
        {
            var options = new FileStreamOptions
            {
                Mode = FileMode.CreateNew,
                Access = FileAccess.ReadWrite,
                Share = Share,
            };
            if (!OperatingSystem.IsWindows())
                options.UnixCreateMode = PrivateFile;
            using var created = File.Open(dbPath, options);
        }
        catch (IOException) when (File.Exists(dbPath)) { }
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
