using System.Runtime.Versioning;
using Dg.Phone.Cli;
using Dg.Phone.Store;
using Dg.Phone.Tests.Store;

namespace Dg.Phone.Tests.Cli;

public sealed class PhoneEligibilityTests
{
    [Fact]
    public void Check_HomeWithAStoredNumberKey_ReturnsTheHome()
    {
        using var rig = new PhoneHomeRig();

        var home = PhoneEligibility.Check(rig.Env);

        Assert.NotNull(home);
        Assert.Equal(rig.Paths.PhoneRoot, home.Paths.PhoneRoot);
    }

    [Fact]
    public void Check_HomeWithANumberKeyKeptInAFile_ReturnsTheHome()
    {
        using var rig = new PhoneHomeRig(storeKey: false);

        Assert.NotNull(PhoneEligibility.Check(rig.Env));
    }

    [Fact]
    public void ReadFacts_HomeWithAStoredNumberKey_ReportsVersionAndKey()
    {
        using var rig = new PhoneHomeRig();

        var facts = PhoneEligibility.ReadFacts(PhoneDb.PathIn(rig.Paths));

        Assert.Equal(new PhoneEligibility.DbFacts(PhoneDb.SchemaVersion, true), facts);
    }

    [Fact]
    public void Check_EligibleHome_ChangesNothingOnDisk()
    {
        using var rig = new PhoneHomeRig();
        var before = rig.Snapshot();

        PhoneEligibility.Check(rig.Env);

        Assert.Equal(before, rig.Snapshot());
        Assert.True(rig.WalIsAbsentOrEmpty());
    }

    [Theory]
    [InlineData(PhoneDb.SchemaVersion, true)]
    [InlineData(PhoneDb.SchemaVersion + 1, false)]
    public void Check_WalFileFromAStoppedProcessWithNoShmFile_ReadsItAndChangesNoFile(long version, bool eligible)
    {
        using var rig = new PhoneHomeRig();
        LeaveWal(PhoneDb.PathIn(rig.Paths), version);
        var before = AllFiles(rig.Paths.PhoneRoot);

        var home = PhoneEligibility.Check(rig.Env);

        Assert.Equal(eligible, home is not null);
        Assert.Equal(before, AllFiles(rig.Paths.PhoneRoot));
    }

    [Fact]
    public void Check_WalFileWhileAnotherProcessUsesTheDatabase_ReadsTheNewVersion()
    {
        using var rig = new PhoneHomeRig();
        using var connection = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={PhoneDb.PathIn(rig.Paths)};Pooling=False");
        connection.Open();
        PhoneDbHarness.Execute(connection, "PRAGMA journal_mode = WAL");
        PhoneDbHarness.Execute(connection, $"PRAGMA user_version = {PhoneDb.SchemaVersion + 1}");

        Assert.Null(PhoneEligibility.Check(rig.Env));
        PhoneDbHarness.Execute(connection, $"PRAGMA user_version = {PhoneDb.SchemaVersion}");
        Assert.NotNull(PhoneEligibility.Check(rig.Env));
    }

    internal static void LeaveWal(string path, long version)
    {
        var saved = path + ".saved";
        using (var connection = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={path};Pooling=False"))
        {
            connection.Open();
            PhoneDbHarness.Execute(connection, "PRAGMA journal_mode = WAL");
            PhoneDbHarness.Execute(connection, "PRAGMA user_version = 3");
            PhoneDbHarness.Execute(connection, $"PRAGMA user_version = {version}");
            File.Copy(path, saved);
            File.Copy(path + "-wal", saved + "-wal");
        }
        File.Move(saved, path, overwrite: true);
        File.Move(saved + "-wal", path + "-wal", overwrite: true);
        File.Delete(path + "-shm");
    }

    internal static string[] AllFiles(string root) =>
        [
            .. Directory
                .GetFiles(root, "*", SearchOption.AllDirectories)
                .Order(StringComparer.Ordinal)
                .Select(static file => $"{file} {Convert.ToHexString(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(file)))}"),
        ];

    public static TheoryData<string> Ineligible() =>
        ["key row with no key", "no number key setting", "number key row missing", "legacy phone folder", "legacy phone-friend folder", "waiting phone-friend line"];

    [Theory]
    [MemberData(nameof(Ineligible))]
    public void Check_IneligibleHome_ReturnsNullAndWritesNothing(string name)
    {
        using var rig = name switch
        {
                        _ => new PhoneHomeRig(),
        };
        Arrange(rig, name);
        var before = rig.Snapshot();

        var home = PhoneEligibility.Check(rig.Env);

        Assert.Null(home);
        Assert.Equal(before, rig.Snapshot());
        Assert.True(rig.WalIsAbsentOrEmpty());
    }

    [Fact]
    public void Check_MalformedNumberKeyJson_ReturnsNull()
    {
        using var rig = new PhoneHomeRig();
        Seed(rig, "UPDATE settings SET value = '{bad' WHERE key = 'number_key'");

        Assert.Null(PhoneEligibility.Check(rig.Env));
    }

    [Fact]
    [SupportedOSPlatform("linux")]
    [SupportedOSPlatform("macos")]
    public void Check_UnreadablePhoneFriendRoot_ReturnsNull()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux() || OperatingSystem.IsMacOS(), "needs a POSIX user that honors modes");
        Assert.SkipWhen(Environment.UserName == "root", "root ignores modes");
        using var rig = new PhoneHomeRig();
        Directory.CreateDirectory(rig.Paths.PhoneFriendRoot);
        File.SetUnixFileMode(rig.Paths.PhoneFriendRoot, UnixFileMode.None);
        try
        {
            Assert.Null(PhoneEligibility.Check(rig.Env));
        }
        finally
        {
            File.SetUnixFileMode(rig.Paths.PhoneFriendRoot, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    [SupportedOSPlatform("linux")]
    [SupportedOSPlatform("macos")]
    public void Check_InaccessiblePhoneFriendLine_ReturnsNull()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux() || OperatingSystem.IsMacOS(), "needs a POSIX user that honors modes");
        Assert.SkipWhen(Environment.UserName == "root", "root ignores modes");
        using var rig = new PhoneHomeRig();
        var line = Path.Combine(rig.Paths.PhoneFriendRoot, "work");
        Directory.CreateDirectory(line);
        File.WriteAllText(Path.Combine(line, "phone-friend.db"), "");
        File.SetUnixFileMode(line, UnixFileMode.None);
        try
        {
            Assert.Null(PhoneEligibility.Check(rig.Env));
        }
        finally
        {
            File.SetUnixFileMode(line, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Theory]
    [InlineData(false, 0L)]
    [InlineData(true, 0L)]
    [InlineData(true, 7L)]
    [InlineData(true, 9L)]
    public void Check_NoDatabaseOrOneBelowVersionTen_ReturnsTheHomeAndWritesNothing(bool database, long userVersion)
    {
        using var rig = database ? new PhoneHomeRig(userVersion: userVersion) : new PhoneHomeRig(database: false);
        var before = rig.Snapshot();

        var home = PhoneEligibility.Check(rig.Env);

        Assert.NotNull(home);
        Assert.Equal(before, rig.Snapshot());
        Assert.Equal(database, File.Exists(PhoneDb.PathIn(rig.Paths)));
    }

    [Fact]
    public void Check_DatabaseNewerThanVersionTen_ReturnsNull()
    {
        using var rig = new PhoneHomeRig(userVersion: 11);

        Assert.Null(PhoneEligibility.Check(rig.Env));
    }

    [Fact]
    public void Check_SqliteLibraryDoesNotLoad_ReturnsNull()
    {
        using var rig = new PhoneHomeRig();

        var home = PhoneEligibility.Check(rig.Env, static _ => throw new DllNotFoundException("e_sqlite3"));

        Assert.Null(home);
    }

    [Fact]
    public void Check_LineDirectoryWithoutADatabase_IsNotWaiting()
    {
        using var rig = new PhoneHomeRig();
        Directory.CreateDirectory(Path.Combine(rig.Paths.PhoneFriendRoot, "work"));

        Assert.NotNull(PhoneEligibility.Check(rig.Env));
    }

    [Fact]
    public void Check_LineNameThePatternRejects_IsNotWaiting()
    {
        using var rig = new PhoneHomeRig();
        var line = Path.Combine(rig.Paths.PhoneFriendRoot, "Work");
        Directory.CreateDirectory(line);
        File.WriteAllText(Path.Combine(line, "phone-friend.db"), "");

        Assert.NotNull(PhoneEligibility.Check(rig.Env));
    }

    private static void Arrange(PhoneHomeRig rig, string name)
    {
        switch (name)
        {
            case "key row with no key":
                Seed(rig, "UPDATE keys SET nsec = NULL, in_store = 0 WHERE id = 'default'");
                break;
            case "no number key setting":
                Seed(rig, "DELETE FROM settings WHERE key = 'number_key'");
                break;
            case "number key row missing":
                Seed(rig, "UPDATE settings SET value = '\"absent\"' WHERE key = 'number_key'");
                break;
            case "legacy phone folder":
                Directory.CreateDirectory(Path.Combine(rig.Paths.LegacyHome, "phone"));
                break;
            case "legacy phone-friend folder":
                Directory.CreateDirectory(Path.Combine(rig.Paths.LegacyHome, "phone-friend"));
                break;
            case "waiting phone-friend line":
                var line = Path.Combine(rig.Paths.PhoneFriendRoot, "work");
                Directory.CreateDirectory(line);
                File.WriteAllText(Path.Combine(line, "phone-friend.db"), "");
                break;
        }
    }

    private static void Seed(PhoneHomeRig rig, string sql)
    {
        using var connection = new Microsoft.Data.Sqlite.SqliteConnection($"Data Source={PhoneDb.PathIn(rig.Paths)};Pooling=False");
        connection.Open();
        PhoneDbHarness.Execute(connection, sql);
    }
}
