using System.Buffers.Binary;
using System.Globalization;
using Dg.Core.Files;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Store;

public sealed partial class DaemonDb : IDisposable
{
    public const int BusyTimeoutMs = 5000;
    public const int BusyRetryDelayMs = 10;
    public const int SchemaVersion = 16;

    private const int SqliteBusy = 5;
    private const int HeaderBytes = 100;
    private const int HeaderVersionOffset = 60;
    private const int HeaderSchemaCookieOffset = 40;
    private const string SnapshotResource = "daemon-schema-v16.sql";
    private const string TimeFormat = "yyyy-MM-dd'T'HH:mm:ss.fff'Z'";
    private static readonly byte[] HeaderMagic = "SQLite format 3\0"u8.ToArray();

    private readonly SqliteConnection _connection;

    private DaemonDb(SqliteConnection connection, string path)
    {
        _connection = connection;
        FilePath = path;
    }

    public string FilePath { get; }

    public int UserVersion => SchemaVersion;

    public static ADaemonDbOpenOutcome Open(string dbPath, DaemonDbOptions options)
    {
        ArgumentNullException.ThrowIfNull(dbPath);
        ArgumentNullException.ThrowIfNull(options);
        EnsureDirectory(System.IO.Path.GetDirectoryName(dbPath)!, options.Warn);
        var state = ReadFileState(dbPath, options.BusyTimeoutMs);
        if (state.UserVersion > SchemaVersion)
            throw new ForwardOnlyVersionException(state.UserVersion, SchemaVersion);
        if (state.UserVersion < SchemaVersion && state is not { UserVersion: 0, Blank: true })
            return new DaemonDbNeedsBunMigration(state.UserVersion);
        var recorded = state.UserVersion;
        var connection = Connect(dbPath, options.BusyTimeoutMs);
        try
        {
            ApplyPragmas(connection, options.BusyTimeoutMs);
            if (recorded == 0 && CreateFromSnapshot(connection) is { } found)
            {
                connection.Dispose();
                return found > SchemaVersion
                    ? throw new ForwardOnlyVersionException(found, SchemaVersion)
                    : new DaemonDbNeedsBunMigration(found);
            }
            return new DaemonDbOpened(new DaemonDb(connection, dbPath));
        }
        catch
        {
            connection.Dispose();
            throw;
        }
    }

    public void Dispose() => _connection.Dispose();

    internal long QueryPragma(string name)
    {
        if (name is not ("page_size" or "user_version" or "synchronous" or "foreign_keys" or "busy_timeout" or "secure_delete"))
            throw new ArgumentException($"pragma {name} is not queryable", nameof(name));
        return Count($"PRAGMA {name}");
    }

    internal static string Iso(DateTimeOffset at) => at.UtcDateTime.ToString(TimeFormat, CultureInfo.InvariantCulture);

    private static void EnsureDirectory(string dir, Action<string>? warn)
    {
        if (!Directory.Exists(dir))
        {
            PrivateFile.EnsureDirectory(dir);
            return;
        }
        if (OperatingSystem.IsWindows())
            return;
        var mode = (int)File.GetUnixFileMode(dir) & 0b111_111_111;
        if (mode == 0b111_000_000)
            return;
        warn?.Invoke(
            $"dg daemon: daemon directory {dir} had mode {Convert.ToString(mode, 8)} (expected 0700) — fixing; a permissive directory may have exposed the database or -wal sidecar"
        );
        File.SetUnixFileMode(dir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    internal readonly record struct FileState(int UserVersion, bool Blank);

    private static FileState ReadFileState(string dbPath, int busyTimeoutMs)
    {
        var walPending = HasPendingWal(dbPath);
        try
        {
            using var stream = new FileStream(dbPath, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            if (stream.Length == 0 && !walPending)
                return new FileState(0, true);
            Span<byte> header = stackalloc byte[HeaderBytes];
            if (stream.Read(header) < HeaderBytes || !header[..HeaderMagic.Length].SequenceEqual(HeaderMagic))
                return walPending ? ReadThroughWal(dbPath, busyTimeoutMs) : throw new InvalidDataException($"{dbPath}: file is not a database");
            if (walPending)
                return ReadThroughWal(dbPath, busyTimeoutMs);
            var version = BinaryPrimitives.ReadInt32BigEndian(header[HeaderVersionOffset..]);
            var cookie = BinaryPrimitives.ReadInt32BigEndian(header[HeaderSchemaCookieOffset..]);
            return new FileState(version, version == 0 && cookie == 0);
        }
        catch (Exception ex) when (ex is FileNotFoundException or DirectoryNotFoundException)
        {
            return new FileState(0, true);
        }
        catch (IOException)
        {
            return walPending ? ReadThroughWal(dbPath, busyTimeoutMs) : ReadImmutable(dbPath);
        }
    }

    internal static bool HasPendingWal(string dbPath) => new FileInfo(dbPath + "-wal") is { Exists: true, Length: > 0 };

    internal static FileState ReadThroughWal(string dbPath, int busyTimeoutMs = BusyTimeoutMs)
    {
        using var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder { DataSource = dbPath, Mode = SqliteOpenMode.ReadOnly, Pooling = false, DefaultTimeout = BusySeconds(busyTimeoutMs) }.ToString()
        );
        connection.Open();
        using var snapshot = connection.BeginTransaction(deferred: true);
        var version = ReadInt(connection, "PRAGMA user_version", snapshot);
        var cookie = ReadInt(connection, "PRAGMA schema_version", snapshot);
        return new FileState(version, version == 0 && cookie == 0);
    }

    private static FileState ReadImmutable(string dbPath)
    {
        using var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder { DataSource = new Uri(dbPath).AbsoluteUri + "?immutable=1", Mode = SqliteOpenMode.ReadOnly, Pooling = false }.ToString()
        );
        connection.Open();
        var version = ReadInt(connection, "PRAGMA user_version");
        var cookie = ReadInt(connection, "PRAGMA schema_version");
        return new FileState(version, version == 0 && cookie == 0);
    }

    private static int ReadInt(SqliteConnection connection, string sql, SqliteTransaction? transaction = null)
    {
        using var command = connection.CreateCommand();
        command.Transaction = transaction;
        command.CommandText = sql;
        return Convert.ToInt32(command.ExecuteScalar(), CultureInfo.InvariantCulture);
    }

    private static SqliteConnection Connect(string dbPath, int busyTimeoutMs)
    {
        var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder
            {
                DataSource = dbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,
                DefaultTimeout = BusySeconds(busyTimeoutMs),
            }.ToString()
        );
        connection.Open();
        return connection;
    }

    private static int BusySeconds(int busyTimeoutMs) => Math.Max(1, (busyTimeoutMs + 999) / 1000);

    private static void ApplyPragmas(SqliteConnection connection, int busyTimeoutMs)
    {
        Pragma(connection, $"PRAGMA busy_timeout = {busyTimeoutMs.ToString(CultureInfo.InvariantCulture)}");
        var deadline = Environment.TickCount64 + busyTimeoutMs;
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

    private static int? CreateFromSnapshot(SqliteConnection connection)
    {
        Pragma(connection, "BEGIN IMMEDIATE");
        try
        {
            using var read = connection.CreateCommand();
            read.CommandText = "PRAGMA user_version";
            var found = Convert.ToInt32(read.ExecuteScalar(), CultureInfo.InvariantCulture);
            read.CommandText = "SELECT COUNT(*) FROM sqlite_master";
            var objects = Convert.ToInt64(read.ExecuteScalar(), CultureInfo.InvariantCulture);
            if (found != 0 || objects != 0)
            {
                Pragma(connection, "ROLLBACK");
                return found == SchemaVersion ? null : found;
            }
            using var create = connection.CreateCommand();
            create.CommandText = Snapshot();
            create.ExecuteNonQuery();
            Pragma(connection, "COMMIT");
            return null;
        }
        catch
        {
            try
            {
                Pragma(connection, "ROLLBACK");
            }
            catch (SqliteException) { }
            throw;
        }
    }

    private static string Snapshot()
    {
        using var stream =
            typeof(DaemonDb).Assembly.GetManifestResourceStream(SnapshotResource)
            ?? throw new InvalidOperationException($"the {SnapshotResource} resource is not embedded");
        using var reader = new StreamReader(stream);
        return reader.ReadToEnd();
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

    private long Count(string sql, params ReadOnlySpan<(string Name, object? Value)> args)
    {
        using var command = Command(sql, args);
        return command.ExecuteScalar() is long value ? value : 0;
    }

    internal T InImmediateTransaction<T>(Func<T> work) => Immediate(work);

    private T Immediate<T>(Func<T> work)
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

    private static string? Text(SqliteDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetString(ordinal);

    private static long? Integer(SqliteDataReader reader, int ordinal) => reader.IsDBNull(ordinal) ? null : reader.GetInt64(ordinal);

    private static byte[] Blob(SqliteDataReader reader, int ordinal) => (byte[])reader.GetValue(ordinal);
}
