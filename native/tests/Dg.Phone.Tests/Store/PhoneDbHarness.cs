using System.Text.Json;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Store;

internal sealed class MutableTime(long seconds) : TimeProvider
{
    public long Seconds { get; set; } = seconds;

    public bool FreezeTimestamp { get; set; }

    public override DateTimeOffset GetUtcNow() => DateTimeOffset.FromUnixTimeSeconds(Seconds);

    public override long GetTimestamp() => FreezeTimestamp ? 0 : base.GetTimestamp();
}

internal sealed class PhoneDbHarness : IDisposable
{
    public const long Start = 1_800_000_000;

    public PhoneDbHarness(long userVersion = PhoneDb.SchemaVersion, bool wal = false, string? dir = null)
    {
        Dir = dir is null
            ? Directory.CreateTempSubdirectory("dg-phone-db-").FullName
            : Directory.CreateDirectory(dir).FullName;
        Build(userVersion, wal);
    }

    public string Dir { get; }

    public string DbPath => Path.Combine(Dir, "phone.db");

    public MutableTime Time { get; } = new(Start);

    public PhoneDb Open() =>
        PhoneDb.OpenAt(DbPath, Dir, Time) is Opened opened
            ? opened.Db
            : throw new InvalidOperationException("the harness database did not open");

    public AOpenOutcome TryOpen() => PhoneDb.OpenAt(DbPath, Dir, Time);

    public void Dispose() => Directory.Delete(Dir, recursive: true);

    public static void Seed(PhoneDb db, string sql, params (string Name, object? Value)[] args) =>
        Execute(db.Connection, sql, args);

    public static void SeedKey(PhoneDb db, string id, long createdAt = Start) =>
        Seed(
            db,
            "INSERT OR IGNORE INTO keys (id, nsec, in_store, created_at) VALUES ($id, NULL, 1, $createdAt)",
            ("$id", id),
            ("$createdAt", createdAt)
        );

    public static void Execute(
        SqliteConnection connection,
        string sql,
        params (string Name, object? Value)[] args
    )
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        foreach (var (name, value) in args)
            command.Parameters.AddWithValue(name, value ?? DBNull.Value);
        command.ExecuteNonQuery();
    }

    public static MessageWrite Message(string id, long ts, string sender = "npub1them") =>
        new(id, "in", ts, sender, sender, $"text of {id}", 0);

    private void Build(long userVersion, bool wal)
    {
        using var schema = PhoneFixtures.Load("db/schema.json");
        using var connection = new SqliteConnection(
            new SqliteConnectionStringBuilder
            {
                DataSource = DbPath,
                Mode = SqliteOpenMode.ReadWriteCreate,
                Pooling = false,
            }.ToString()
        );
        connection.Open();
        Execute(connection, "PRAGMA synchronous = OFF");
        if (wal)
            Execute(connection, "PRAGMA journal_mode = WAL");
        Execute(connection, "BEGIN");
        foreach (var statement in schema.RootElement.GetProperty("statements").EnumerateArray())
            Execute(connection, statement.GetString()!);
        Execute(connection, $"PRAGMA user_version = {userVersion}");
        Execute(connection, "COMMIT");
    }
}
