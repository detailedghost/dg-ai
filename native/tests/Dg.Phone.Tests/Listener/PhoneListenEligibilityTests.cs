using Dg.Core.Paths;
using Dg.Phone.Listener;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;
using Dg.Phone.Tests.Store.Schema;

namespace Dg.Phone.Tests.Listener;

public sealed class PhoneListenEligibilityTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-eligible-").FullName;
    private readonly DgPaths _paths;
    private readonly PhoneDbHarness _harness;
    private readonly PhoneDb _db;

    public PhoneListenEligibilityTests()
    {
        _paths = PidTestPaths.In(_root);
        _harness = new PhoneDbHarness(dir: _paths.PhoneRoot);
        _db = _harness.Open();
        Store("default");
        _db.SetJson("number_key", "\"default\"");
        _db.SetJson("roster", "false");
    }

    public void Dispose()
    {
        _db.Dispose();
        _harness.Dispose();
        Directory.Delete(_root, recursive: true);
    }

    private void Store(string id) =>
        PhoneDbHarness.Seed(_db, "INSERT OR REPLACE INTO keys (id, nsec, in_store, created_at) VALUES ($id, NULL, 1, 0)", ("$id", id));

    [Fact]
    public void Eligible_StoreKeyAndRosterOff_IsTrue()
    {
        Assert.True(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_RosterOn_IsTrue()
    {
        _db.SetJson("roster", "true");

        Assert.True(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_RosterSettingMissing_IsTrue()
    {
        PhoneDbHarness.Seed(_db, "DELETE FROM settings WHERE key = 'roster'");

        Assert.True(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_NumberKeyJsonIsMalformed_IsFalse()
    {
        _db.SetJson("number_key", "{not json");

        Assert.False(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_NumberKeyIdUnset_IsFalse()
    {
        PhoneDbHarness.Seed(_db, "DELETE FROM settings WHERE key = 'number_key'");

        Assert.False(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_NumberKeyRowMissing_IsFalse()
    {
        _db.SetJson("number_key", "\"absent\"");

        Assert.False(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_NumberKeyKeptInTheFile_IsTrue()
    {
        PhoneDbHarness.Seed(_db, "UPDATE keys SET nsec = 'nsec1x', in_store = 0 WHERE id = 'default'");

        Assert.True(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_NumberKeyRowHoldsNoKey_IsFalse()
    {
        PhoneDbHarness.Seed(_db, "UPDATE keys SET nsec = NULL, in_store = 0 WHERE id = 'default'");

        Assert.False(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_AnotherLiveListenerHasAPidFile_IsFalse()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the other listener is a POSIX sleep");
        File.WriteAllText(PidFile.PathIn(_paths), $$"""{"pid":{{Environment.ProcessId}}}""");
        var other = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("sleep", "30"))!;
        try
        {
            File.WriteAllText(PidFile.PathIn(_paths), $$"""{"pid":{{other.Id}}}""");

            Assert.False(PhoneListenCommand.Eligible(_db, _paths));
        }
        finally
        {
            other.Kill();
            other.WaitForExit();
            other.Dispose();
        }
    }

    [Fact]
    public void Eligible_StalePidFileOfADeadProcess_IsTrue()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the dead process is a POSIX shell");
        using var child = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("/bin/sh", ["-c", "exit 0"]))!;
        child.WaitForExit();
        File.WriteAllText(PidFile.PathIn(_paths), $$"""{"pid":{{child.Id}}}""");

        Assert.True(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void OpenDb_MissingDatabase_CreatesAVersionTenDatabase()
    {
        using var empty = new TempPaths();

        using var db = PhoneListenCommand.OpenDb(empty.Paths);

        Assert.NotNull(db);
        Assert.True(File.Exists(PhoneDb.PathIn(empty.Paths)));
    }

    [Fact]
    public void OpenDb_OlderSchemaVersion_UpgradesIt()
    {
        using var old = new TempPaths(seed: "from-7");

        using var db = PhoneListenCommand.OpenDb(old.Paths);

        Assert.NotNull(db);
        Assert.Equal(PhoneDb.SchemaVersion, SchemaRig.Scalar(db.Connection, "PRAGMA user_version"));
    }

    [Fact]
    public void OpenDb_NewerSchemaVersion_IsNull()
    {
        using var newer = new TempPaths(userVersion: 11);

        Assert.Null(PhoneListenCommand.OpenDb(newer.Paths));
    }

    [Fact]
    public void OpenDb_CurrentSchema_Opens()
    {
        using var current = new TempPaths(userVersion: PhoneDb.SchemaVersion);

        using var db = PhoneListenCommand.OpenDb(current.Paths);

        Assert.NotNull(db);
    }

    private sealed class TempPaths : IDisposable
    {
        private readonly string _dir = Directory.CreateTempSubdirectory("dg-phone-open-").FullName;
        private readonly PhoneDbHarness? _built;

        public TempPaths(long? userVersion = null, string? seed = null)
        {
            Paths = PidTestPaths.In(_dir);
            if (seed is not null)
            {
                Directory.CreateDirectory(Paths.PhoneRoot);
                using var connection = SchemaRig.Raw(PhoneDb.PathIn(Paths), Microsoft.Data.Sqlite.SqliteOpenMode.ReadWriteCreate);
                foreach (var statement in SchemaRig.Case(seed).GetProperty("seed").EnumerateArray())
                    SchemaRig.Exec(connection, statement.GetString()!);
            }
            if (userVersion is { } version)
                _built = new PhoneDbHarness(version, dir: Paths.PhoneRoot);
        }

        public DgPaths Paths { get; }

        public void Dispose()
        {
            _built?.Dispose();
            Directory.Delete(_dir, recursive: true);
        }
    }
}
