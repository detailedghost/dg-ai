using Dg.Core.Paths;
using Dg.Phone.Listener;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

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
    public void Eligible_RosterOn_IsFalseBecauseAgentDiscoveryStaysInBun()
    {
        _db.SetJson("roster", "true");

        Assert.False(PhoneListenCommand.Eligible(_db, _paths));
    }

    [Fact]
    public void Eligible_RosterSettingMissing_IsFalseBecauseTheDefaultIsOn()
    {
        PhoneDbHarness.Seed(_db, "DELETE FROM settings WHERE key = 'roster'");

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
    public void Eligible_NumberKeyKeptInTheFile_IsFalseBecauseOnlyBunCanMoveItToTheStore()
    {
        PhoneDbHarness.Seed(_db, "UPDATE keys SET nsec = 'nsec1x', in_store = 0 WHERE id = 'default'");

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
    public void OpenDb_MissingDatabase_IsNull()
    {
        using var empty = new TempPaths();

        Assert.Null(PhoneListenCommand.OpenDb(empty.Paths));
    }

    [Fact]
    public void OpenDb_WrongSchemaVersion_IsNull()
    {
        using var old = new TempPaths(userVersion: 9);

        Assert.Null(PhoneListenCommand.OpenDb(old.Paths));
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

        public TempPaths(long? userVersion = null)
        {
            Paths = PidTestPaths.In(_dir);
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
