using Dg.Phone.Store.Schema;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Store.Schema;

public sealed class PhoneSchemaTests : IDisposable
{
    private readonly SchemaRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private static string Snapshot(string path)
    {
        using var connection = SchemaRig.Raw(path, SqliteOpenMode.ReadOnly);
        return SchemaRig.Dump(connection);
    }

    [Theory]
    [MemberData(nameof(CaseNames))]
    public void Migrate_FromSeededVersion_MatchesTheBunResult(string name)
    {
        var fixtureCase = SchemaRig.Case(name);
        _rig.Seed(fixtureCase);

        var outcome = PhoneSchema.Migrate(_rig.DbPath, _rig.Dir);

        var migrated = Assert.IsType<Migrated>(outcome);
        migrated.Connection.Dispose();
        Assert.Equal(PhoneSchema.Latest - migrated.From, migrated.StepsRun);
        Assert.Equal(SchemaRig.Golden(name), _rig.DumpFile());
    }

    public static TheoryData<string> CaseNames() => SchemaRig.CaseNames();

    [Fact]
    public void Migrate_FromVersionFive_SetsReceivedAtToTsOnOldRows()
    {
        _rig.Seed(SchemaRig.Case("from-5"));

        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();

        using var connection = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadOnly);
        Assert.Equal(5, SchemaRig.Scalar(connection, "SELECT COUNT(*) FROM messages"));
        Assert.Equal(
            0,
            SchemaRig.Scalar(connection, "SELECT COUNT(*) FROM messages WHERE received_at <> ts")
        );
    }

    [Fact]
    public void Migrate_AtLatestVersion_RunsNoStep()
    {
        _rig.Seed(SchemaRig.Case("from-9"));
        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();

        var again = Assert.IsType<Migrated>(PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));
        again.Connection.Dispose();

        Assert.Equal(0, again.StepsRun);
        Assert.Equal(PhoneSchema.Latest, again.From);
    }

    [Fact]
    public void Migrate_NewerVersion_RefusesAndLeavesTheBytes()
    {
        using (var connection = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWriteCreate))
        {
            SchemaRig.Exec(connection, "CREATE TABLE stranger (id TEXT PRIMARY KEY) STRICT");
            SchemaRig.Exec(connection, "PRAGMA user_version = 11");
        }
        var before = File.ReadAllBytes(_rig.DbPath);

        var outcome = PhoneSchema.Migrate(_rig.DbPath, _rig.Dir);

        var refused = Assert.IsType<NewerSchema>(outcome);
        Assert.Equal(11, refused.Found);
        Assert.Equal(
            "database schema user_version 11 is newer than this binary's supported version 10 — refusing to open a database written by a newer build",
            refused.Message
        );
        Assert.Equal(before, File.ReadAllBytes(_rig.DbPath));
        Assert.Equal(
            [Path.GetFileName(_rig.DbPath)],
            Directory.GetFiles(_rig.Dir).Select(Path.GetFileName)
        );
    }

    [Fact]
    public void Migrate_KilledBetweenSevenAndEight_NextOpenMatchesTheGolden()
    {
        _rig.Seed(SchemaRig.Case("from-5"));

        Assert.Throws<OperationCanceledException>(() =>
            PhoneSchema.Migrate(
                _rig.DbPath,
                _rig.Dir,
                version =>
                {
                    if (version == 7)
                        throw new OperationCanceledException();
                }
            )
        );

        using (var half = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadOnly))
            Assert.Equal(7, SchemaRig.Scalar(half, "PRAGMA user_version"));
        var resumed = Assert.IsType<Migrated>(PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));
        resumed.Connection.Dispose();
        Assert.Equal(7, resumed.From);
        Assert.Equal(3, resumed.StepsRun);
        Assert.Equal(SchemaRig.Golden("from-5"), _rig.DumpFile());
    }

    [Fact]
    public void Migrate_StepFailsPartway_RollsBackThatStepOnly()
    {
        _rig.Seed(SchemaRig.Case("from-8"));
        using (var connection = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWrite))
        {
            SchemaRig.Exec(connection, "CREATE TABLE ext_reads (stray TEXT) STRICT");
        }

        Assert.ThrowsAny<SqliteException>(() => PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));

        using var after = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadOnly);
        Assert.Equal(8, SchemaRig.Scalar(after, "PRAGMA user_version"));
        Assert.Equal(
            0,
            SchemaRig.Scalar(
                after,
                "SELECT COUNT(*) FROM pragma_table_info('messages') WHERE name IN ('ext', 'peer_ext')"
            )
        );
    }

    [Fact]
    public void Migrate_NewFile_IsPrivateAndMatchesTheBunResult()
    {
        var fresh = Path.Combine(_rig.Dir, "home", "phone");
        var path = Path.Combine(fresh, "phone.db");

        var outcome = Assert.IsType<Migrated>(PhoneSchema.Migrate(path, fresh));
        using var connection = outcome.Connection;

        if (!OperatingSystem.IsWindows())
        {
            Assert.Equal(
                UnixFileMode.UserRead | UnixFileMode.UserWrite,
                File.GetUnixFileMode(path)
            );
            Assert.Equal(
                UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute,
                File.GetUnixFileMode(fresh)
            );
        }
        Assert.Equal(0, outcome.From);
        using var pragmas = PhoneFixtures.Load("db/upgrade.json");
        var expected = pragmas.RootElement.GetProperty("pragmas");
        Assert.Equal(expected.Text("journal_mode"), Text(connection, "journal_mode"));
        foreach (var name in new[] { "synchronous", "foreign_keys", "secure_delete", "busy_timeout" })
            Assert.Equal(expected.GetProperty(name).GetInt64(), SchemaRig.Scalar(connection, $"PRAGMA {name}"));
        Assert.Equal(SchemaRig.Golden("from-0"), SchemaRig.Dump(connection));
    }

    [Fact]
    public void Migrate_LooseFileMode_IsTightened()
    {
        if (OperatingSystem.IsWindows())
            return;
        File.WriteAllBytes(_rig.DbPath, []);
        File.SetUnixFileMode(_rig.DbPath, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);

        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(_rig.DbPath));
    }

    [Fact]
    public void Schema_FixtureForTheNewestVersion_IsUnchanged()
    {
        using var schema = PhoneFixtures.Load("db/schema.json");
        _rig.Seed(SchemaRig.Case("from-0"));
        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();

        using var connection = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadOnly);
        using var command = connection.CreateCommand();
        command.CommandText = "SELECT sql FROM sqlite_master WHERE sql IS NOT NULL ORDER BY rowid";
        using var reader = command.ExecuteReader();
        var actual = new List<string>();
        while (reader.Read())
            actual.Add(reader.GetString(0));
        Assert.Equal(
            schema.RootElement.GetProperty("statements").EnumerateArray().Select(s => s.GetString()),
            actual
        );
    }

    private string CopyLive(string name)
    {
        var copy = Directory.CreateDirectory(Path.Combine(_rig.Dir, name)).FullName;
        foreach (var suffix in new[] { "", "-wal", "-shm" })
        {
            if (File.Exists(_rig.DbPath + suffix))
                File.Copy(_rig.DbPath + suffix, Path.Combine(copy, "phone.db" + suffix), true);
        }
        return copy;
    }

    [Fact]
    public void Migrate_NewerVersionInLeftoverWal_RefusesWithoutWriting()
    {
        string copy;
        using (var live = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWriteCreate))
        {
            SchemaRig.Exec(live, "PRAGMA journal_mode = WAL");
            SchemaRig.Exec(live, "PRAGMA wal_autocheckpoint = 0");
            SchemaRig.Exec(live, "CREATE TABLE stranger (id TEXT PRIMARY KEY) STRICT");
            SchemaRig.Exec(live, "PRAGMA user_version = 11");
            copy = CopyLive("crashed");
        }
        var path = Path.Combine(copy, "phone.db");
        var main = File.ReadAllBytes(path);
        var wal = File.ReadAllBytes(path + "-wal");
        Assert.NotEmpty(wal);

        var outcome = PhoneSchema.Migrate(path, copy);

        Assert.Equal(11, Assert.IsType<NewerSchema>(outcome).Found);
        Assert.Equal(main, File.ReadAllBytes(path));
        Assert.Equal(wal, File.ReadAllBytes(path + "-wal"));
    }

    [Fact]
    public void Migrate_NewerVersionInCleanWal_RefusesAndLeavesNoSidecars()
    {
        using (var live = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWriteCreate))
        {
            SchemaRig.Exec(live, "PRAGMA journal_mode = WAL");
            SchemaRig.Exec(live, "CREATE TABLE stranger (id TEXT PRIMARY KEY) STRICT");
            SchemaRig.Exec(live, "PRAGMA user_version = 11");
        }
        Assert.False(File.Exists(_rig.DbPath + "-wal"));
        Assert.False(File.Exists(_rig.DbPath + "-shm"));
        var before = File.ReadAllBytes(_rig.DbPath);

        var outcome = PhoneSchema.Migrate(_rig.DbPath, _rig.Dir);

        Assert.Equal(11, Assert.IsType<NewerSchema>(outcome).Found);
        Assert.Equal(before, File.ReadAllBytes(_rig.DbPath));
        Assert.False(File.Exists(_rig.DbPath + "-wal"));
        Assert.False(File.Exists(_rig.DbPath + "-shm"));
    }

    [Fact]
    public void Migrate_NewerVersionInLeftoverWalBehindSymlink_RefusesWithoutWriting()
    {
        if (OperatingSystem.IsWindows())
            return;
        string copy;
        using (var live = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWriteCreate))
        {
            SchemaRig.Exec(live, "PRAGMA journal_mode = WAL");
            SchemaRig.Exec(live, "PRAGMA wal_autocheckpoint = 0");
            SchemaRig.Exec(live, "CREATE TABLE stranger (id TEXT PRIMARY KEY) STRICT");
            SchemaRig.Exec(live, "PRAGMA user_version = 11");
            copy = CopyLive("target");
        }
        var home = Directory.CreateDirectory(Path.Combine(_rig.Dir, "home")).FullName;
        var link = Path.Combine(home, "phone.db");
        File.CreateSymbolicLink(link, Path.Combine(copy, "phone.db"));
        var main = File.ReadAllBytes(Path.Combine(copy, "phone.db"));
        var wal = File.ReadAllBytes(Path.Combine(copy, "phone.db-wal"));

        var outcome = PhoneSchema.Migrate(link, home);

        Assert.Equal(11, Assert.IsType<NewerSchema>(outcome).Found);
        Assert.Equal(main, File.ReadAllBytes(Path.Combine(copy, "phone.db")));
        Assert.Equal(wal, File.ReadAllBytes(Path.Combine(copy, "phone.db-wal")));
    }

    [Fact]
    public void Migrate_UpgradedByAnotherProcessAfterTheProbe_RefusesBeforeAnyPragma()
    {
        using (var seed = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWriteCreate))
            SchemaRig.Exec(seed, "CREATE TABLE stranger (id TEXT PRIMARY KEY) STRICT");

        var outcome = PhoneSchema.Migrate(
            _rig.DbPath,
            _rig.Dir,
            version =>
            {
                if (version != 0)
                    return;
                using var other = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWrite);
                SchemaRig.Exec(other, "PRAGMA user_version = 11");
            }
        );

        Assert.Equal(11, Assert.IsType<NewerSchema>(outcome).Found);
        using var after = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadOnly);
        Assert.Equal("delete", Text(after, "journal_mode"));
    }

    [Fact]
    public void Migrate_KilledWithLeftoverWal_NextOpenRecoversAndMatchesTheGolden()
    {
        _rig.Seed(SchemaRig.Case("from-5"));
        string? copy = null;
        Assert.Throws<OperationCanceledException>(() =>
            PhoneSchema.Migrate(
                _rig.DbPath,
                _rig.Dir,
                version =>
                {
                    if (version != 7)
                        return;
                    copy = CopyLive("crashed");
                    throw new OperationCanceledException();
                }
            )
        );
        Assert.True(new FileInfo(Path.Combine(copy!, "phone.db-wal")).Length > 0);

        var resumed = Assert.IsType<Migrated>(
            PhoneSchema.Migrate(Path.Combine(copy!, "phone.db"), copy!)
        );
        resumed.Connection.Dispose();

        Assert.Equal(7, resumed.From);
        Assert.Equal(3, resumed.StepsRun);
        using var connection = SchemaRig.Raw(
            Path.Combine(copy!, "phone.db"),
            SqliteOpenMode.ReadOnly
        );
        Assert.Equal(SchemaRig.Golden("from-5"), SchemaRig.Dump(connection));
    }

    [Theory]
    [InlineData(3)]
    [InlineData(10)]
    public void Migrate_NewerVersionAppearsMidRun_RefusesAndStops(long bumpAfter)
    {
        _rig.Seed(SchemaRig.Case("from-1"));

        var outcome = PhoneSchema.Migrate(
            _rig.DbPath,
            _rig.Dir,
            version =>
            {
                if (version != bumpAfter)
                    return;
                using var other = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWrite);
                SchemaRig.Exec(other, "PRAGMA user_version = 11");
            }
        );

        Assert.Equal(11, Assert.IsType<NewerSchema>(outcome).Found);
        using var after = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadOnly);
        Assert.Equal(11, SchemaRig.Scalar(after, "PRAGMA user_version"));
    }

    [Fact]
    public void Migrate_AnotherProcessHoldsTheFileOpen_StillOpens()
    {
        Assert.SkipWhen(OperatingSystem.IsMacOS(), "a .NET FileStream takes flock, which blocks SQLite on macOS");
        File.WriteAllBytes(_rig.DbPath, []);
        using var holder = new FileStream(
            _rig.DbPath,
            FileMode.Open,
            FileAccess.ReadWrite,
            FileShare.ReadWrite | FileShare.Delete
        );

        var outcome = Assert.IsType<Migrated>(PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));
        outcome.Connection.Dispose();
    }

    [Fact]
    public void Migrate_LooseFolderMode_IsTightened()
    {
        if (OperatingSystem.IsWindows())
            return;
        var loose = Directory.CreateDirectory(Path.Combine(_rig.Dir, "loose")).FullName;
        File.SetUnixFileMode(
            loose,
            UnixFileMode.UserRead
                | UnixFileMode.UserWrite
                | UnixFileMode.UserExecute
                | UnixFileMode.GroupRead
                | UnixFileMode.GroupExecute
                | UnixFileMode.OtherRead
                | UnixFileMode.OtherExecute
        );

        ((Migrated)PhoneSchema.Migrate(Path.Combine(loose, "phone.db"), loose)).Connection.Dispose();

        Assert.Equal(
            UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute,
            File.GetUnixFileMode(loose)
        );
    }

    private static string Text(SqliteConnection connection, string pragma)
    {
        using var command = connection.CreateCommand();
        command.CommandText = $"PRAGMA {pragma}";
        return (string)command.ExecuteScalar()!;
    }
}
