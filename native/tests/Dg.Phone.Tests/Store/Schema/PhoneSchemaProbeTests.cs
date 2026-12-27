using Dg.Phone.Store.Schema;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Store.Schema;

public sealed class PhoneSchemaProbeTests : IDisposable
{
    private readonly SchemaRig _rig = new();

    public void Dispose() => _rig.Dispose();

    [Fact]
    public async Task Migrate_OtherOpensAndWritesRaceIt_NeverFailsOnTheProbe()
    {
        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();
        var failures = new System.Collections.Concurrent.ConcurrentBag<string>();
        var until = Environment.TickCount64 + 5000;
        var workers = Enumerable
            .Range(0, 6)
            .Select(worker =>
                Task.Run(
                    () =>
                    {
                        for (var i = 0; Environment.TickCount64 < until; i++)
                        {
                            try
                            {
                                var opened = (Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir);
                                SchemaRig.Exec(opened.Connection, $"INSERT OR REPLACE INTO settings (key, value) VALUES ('w{worker}-{i % 20}', '{new string('x', 3000)}')");
                                opened.Connection.Dispose();
                            }
                            catch (SqliteException e) when (e.SqliteErrorCode == 5 || e.SqliteErrorCode == 6)
                            { }
                            catch (SqliteException e)
                            {
                                failures.Add(e.Message);
                            }
                        }
                    },
                    TestContext.Current.CancellationToken
                )
            )
            .ToArray();
        await Task.WhenAll(workers);

        Assert.Empty(failures);
    }

    [Fact]
    public void Migrate_FileThatIsNotADatabase_FailsWithASqliteErrorAndLeavesTheBytes()
    {
        File.WriteAllText(_rig.DbPath, new string('z', 4096));
        var before = File.ReadAllBytes(_rig.DbPath);

        Assert.Throws<SqliteException>(() => PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));

        Assert.Equal(before, File.ReadAllBytes(_rig.DbPath));
    }

    [Theory]
    [InlineData("a%41b")]
    [InlineData("a#b?c")]
    [InlineData("a b%25")]
    public void ProbeVersion_HomePathWithUriCharacters_ReadsTheRealFile(string folder)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "folder names with ? are not valid on Windows");
        var dir = Path.Combine(_rig.Dir, folder);
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, "phone.db");
        ((Migrated)PhoneSchema.Migrate(path, dir)).Connection.Dispose();

        Assert.Equal(PhoneSchema.Latest, PhoneSchema.ProbeVersion(path));
    }

    [Fact]
    public void Migrate_NewerDatabaseWithAWalFileFromAStoppedProcess_ChangesNoFile()
    {
        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();
        Cli.PhoneEligibilityTests.LeaveWal(_rig.DbPath, PhoneSchema.Latest + 1);
        var before = Cli.PhoneEligibilityTests.AllFiles(_rig.Dir);

        var outcome = PhoneSchema.Migrate(_rig.DbPath, _rig.Dir);

        Assert.IsType<NewerSchema>(outcome);
        Assert.Equal(before, Cli.PhoneEligibilityTests.AllFiles(_rig.Dir));
    }

    [Theory]
    [InlineData("/home/u/a%41/phone.db", false, "file:/home/u/a%2541/phone.db?immutable=1")]
    [InlineData("/home/u/a#b?c/phone.db", false, "file:/home/u/a%23b%3fc/phone.db?immutable=1")]
    [InlineData("C:\\Users\\u\\a%41\\phone.db", true, "file:///C:/Users/u/a%2541/phone.db?immutable=1")]
    [InlineData("\\\\host\\share\\phone.db", true, "file:////host/share/phone.db?immutable=1")]
    public void ImmutableUri_Path_EscapesPercentQuestionAndHash(string path, bool windows, string expected)
    {
        Assert.Equal(expected, PhoneSchema.ImmutableUri(path, windows));
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void Migrate_MissingParentFolders_AreCreatedPrivate()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        var top = Path.Combine(_rig.Dir, "a");
        var dir = Path.Combine(top, "b", "phone");

        ((Migrated)PhoneSchema.Migrate(Path.Combine(dir, "phone.db"), dir)).Connection.Dispose();

        foreach (var folder in new[] { top, Path.Combine(top, "b"), dir })
            Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(folder));
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void Migrate_DanglingSymlinkAtTheDatabasePath_CreatesTheTargetAsBunDoes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges on Windows");
        var target = Path.Combine(_rig.Dir, "elsewhere.db");
        File.CreateSymbolicLink(_rig.DbPath, target);

        ((Migrated)PhoneSchema.Migrate(_rig.DbPath, _rig.Dir)).Connection.Dispose();

        Assert.True(File.Exists(target));
        Assert.NotNull(new FileInfo(_rig.DbPath).LinkTarget);
        Assert.Equal(PhoneSchema.Latest, PhoneSchema.ProbeVersion(target));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(target));
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void Migrate_NewerDatabaseThatCannotBeRead_FailsAndKeepsTheModes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.IsPrivilegedProcess, "needs enforced Unix file modes");
        SeedNewer();
        var dirMode = (UnixFileMode)0b111_101_101;
        File.SetUnixFileMode(_rig.DbPath, UnixFileMode.None);
        File.SetUnixFileMode(_rig.Dir, dirMode);

        Assert.Throws<SqliteException>(() => PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));

        Assert.Equal(UnixFileMode.None, File.GetUnixFileMode(_rig.DbPath));
        Assert.Equal(dirMode, File.GetUnixFileMode(_rig.Dir));
    }

    [Fact]
    [System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
    public void Migrate_NewerDatabaseInAFolderThatCannotBeSearched_FailsAndKeepsTheModes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.IsPrivilegedProcess, "needs enforced Unix file modes");
        SeedNewer();
        var usable = File.GetUnixFileMode(_rig.Dir);
        File.SetUnixFileMode(_rig.Dir, UnixFileMode.UserRead);
        try
        {
            Assert.Throws<UnauthorizedAccessException>(() => PhoneSchema.Migrate(_rig.DbPath, _rig.Dir));

            Assert.Equal(UnixFileMode.UserRead, File.GetUnixFileMode(_rig.Dir));
        }
        finally
        {
            File.SetUnixFileMode(_rig.Dir, usable);
        }
    }

    private void SeedNewer()
    {
        using var newer = SchemaRig.Raw(_rig.DbPath, SqliteOpenMode.ReadWriteCreate);
        SchemaRig.Exec(newer, "PRAGMA user_version = 11");
    }
}
