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

    private static string Text(SqliteConnection connection, string pragma)
    {
        using var command = connection.CreateCommand();
        command.CommandText = $"PRAGMA {pragma}";
        return (string)command.ExecuteScalar()!;
    }
}
