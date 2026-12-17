using System.Diagnostics;
using System.Runtime.Versioning;
using System.Security.Cryptography;
using Db = Dg.Daemon.DgDb.DgDb;

namespace Dg.Daemon.Tests.DgDb;

public sealed class DgDbLiveFlagTests : IDisposable
{
    private readonly DgDbHome _home = new();

    public void Dispose() => _home.Dispose();

    private string Hash() => Convert.ToHexString(SHA256.HashData(File.ReadAllBytes(_home.DbPath)));

    [Theory]
    [InlineData("1", true)]
    [InlineData("0", false)]
    [InlineData("2", false)]
    [InlineData("-1", false)]
    [InlineData("'1'", false)]
    [InlineData("1.0", false)]
    [InlineData("1.5", false)]
    [InlineData("x'01'", false)]
    [InlineData("'true'", false)]
    public void IsFlagSet_StoredValue_IsLiveOnlyForTheInteger1(string literal, bool expected)
    {
        _home.Create();
        _home.SetMeta("cred_live", literal);

        Assert.Equal(expected, Db.IsFlagSet(_home.DbPath, "cred_live"));
    }

    [Fact]
    public void IsFlagSet_FlagStoredUnderAnotherKey_IsNotSet()
    {
        _home.Create();
        _home.SetMeta("other_live", "1");

        Assert.False(Db.IsFlagSet(_home.DbPath, "cred_live"));
    }

    [Fact]
    public void IsFlagSet_NoFile_IsNotSetAndCreatesNothing()
    {
        Directory.CreateDirectory(_home.Paths.StateDir);

        Assert.False(Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.Empty(Directory.GetFileSystemEntries(_home.Paths.StateDir));
    }

    [Fact]
    public void IsFlagSet_NoStateFolder_IsNotSetAndCreatesNothing()
    {
        Assert.False(Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.False(Directory.Exists(_home.Paths.StateDir));
    }

    [Fact]
    public void IsFlagSet_EmptyFile_IsNotSetAndLeavesTheFileEmpty()
    {
        Directory.CreateDirectory(_home.Paths.StateDir);
        File.WriteAllBytes(_home.DbPath, []);

        Assert.False(Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.Equal(0, new FileInfo(_home.DbPath).Length);
        Assert.Single(Directory.GetFileSystemEntries(_home.Paths.StateDir));
    }

    [Fact]
    public void IsFlagSet_FileWithoutCoreMeta_IsNotSetAndLeavesTheFileUntouched()
    {
        Directory.CreateDirectory(_home.Paths.StateDir);
        using (var raw = RawDb.Create(_home.DbPath))
            RawDb.Run(raw, "CREATE TABLE other (id INTEGER PRIMARY KEY) STRICT");
        Microsoft.Data.Sqlite.SqliteConnection.ClearAllPools();
        var before = Hash();

        Assert.False(Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.Equal(before, Hash());
        Assert.Single(Directory.GetFileSystemEntries(_home.Paths.StateDir));
    }

    [Theory]
    [InlineData("WAL")]
    [InlineData("DELETE")]
    public void IsFlagSet_AClosedHome_LeavesTheFileBytesAndTheFolderAsTheyWere(string journalMode)
    {
        _home.Create(journalMode);
        _home.Close();
        var before = Hash();
        var entries = Directory.GetFileSystemEntries(_home.Paths.StateDir).Order().ToArray();

        Assert.False(Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.Equal(before, Hash());
        Assert.Equal(entries, Directory.GetFileSystemEntries(_home.Paths.StateDir).Order().ToArray());
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void IsFlagSet_PermissiveFile_KeepsItsMode()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "file modes do not apply on Windows");
        _home.Create("DELETE");
        _home.Close();
        File.SetUnixFileMode(_home.DbPath, (UnixFileMode)0b110_100_100);

        Db.IsFlagSet(_home.DbPath, "cred_live");

        Assert.Equal((UnixFileMode)0b110_100_100, File.GetUnixFileMode(_home.DbPath));
    }

    [Fact]
    public void IsFlagSet_DomainAboveTheSupportedVersion_StillReadsTheFlagWithoutTheGuard()
    {
        _home.Create(credVersion: 2);
        _home.SetMeta("cred_live", "1");

        Assert.True(Db.IsFlagSet(_home.DbPath, "cred_live"));
    }

    [Fact]
    public void IsFlagSet_DirectoryAtThePath_IsRefused()
    {
        Directory.CreateDirectory(_home.DbPath);

        var thrown = Assert.Throws<IOException>(() => Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.Contains("not a regular file", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public async Task IsFlagSet_FifoAtThePath_IsRefusedWithoutBlocking()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "FIFOs are POSIX");
        Directory.CreateDirectory(_home.Paths.StateDir);
        using (var mkfifo = Process.Start("mkfifo", _home.DbPath)!)
            mkfifo.WaitForExit();

        var attempt = Task.Run(() => Assert.Throws<IOException>(() => Db.IsFlagSet(_home.DbPath, "cred_live")), TestContext.Current.CancellationToken);

        Assert.Same(attempt, await Task.WhenAny(attempt, Task.Delay(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken)));
        await attempt;
    }

    [Fact]
    public void IsFlagSet_FileLockedByAnotherConnection_WaitsForTheBusyTimeoutThenFailsBusy()
    {
        _home.Create("DELETE");
        using var holder = RawDb.Open(_home.DbPath, readOnly: false);
        RawDb.Run(holder, "BEGIN EXCLUSIVE");
        var clock = Stopwatch.StartNew();

        var thrown = Assert.Throws<Microsoft.Data.Sqlite.SqliteException>(() => Db.IsFlagSet(_home.DbPath, "cred_live"));

        Assert.Equal(5, thrown.SqliteErrorCode);
        Assert.InRange(clock.ElapsedMilliseconds, 4500, 15000);
    }
}
