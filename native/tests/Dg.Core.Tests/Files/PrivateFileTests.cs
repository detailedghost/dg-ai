using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Files;
using Dg.Core.Tests.Daemon;

namespace Dg.Core.Tests.Files;

public sealed class PrivateFileTests
{
    private const UnixFileMode OwnerReadWrite = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    private const UnixFileMode OwnerAll = UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute;

    private static byte[] Bytes(string text) => Encoding.UTF8.GetBytes(text);

    [Fact]
    public void WriteAtomic_NewFile_HoldsExactlyTheGivenBytes()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "data.bin");
        var data = new byte[] { 0, 1, 2, 255, 10, 13 };

        PrivateFile.WriteAtomic(path, data);

        Assert.Equal(data, File.ReadAllBytes(path));
    }

    [Fact]
    public void WriteAtomic_ExistingFile_ReplacesItsContent()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "data.txt");
        File.WriteAllText(path, "old and longer content");

        PrivateFile.WriteAtomic(path, Bytes("new"));

        Assert.Equal("new", File.ReadAllText(path));
    }

    [Fact]
    public void WriteAtomic_Success_LeavesNoTempFile()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "data.txt");

        PrivateFile.WriteAtomic(path, Bytes("content"));

        Assert.Equal([path], Directory.GetFileSystemEntries(home.Root));
    }

    [Fact]
    public void WriteAtomic_RenameFails_ThrowsAndLeavesNoTempFile()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "target");
        Directory.CreateDirectory(path);
        File.WriteAllText(Path.Combine(path, "inside"), "keeps the directory non-empty");

        Assert.ThrowsAny<Exception>(() => PrivateFile.WriteAtomic(path, Bytes("content")));

        Assert.Equal([path], Directory.GetFileSystemEntries(home.Root));
        Assert.Equal(["inside"], Directory.GetFileSystemEntries(path).Select(entry => Path.GetFileName(entry)));
    }

    [Fact]
    public void WriteAtomic_MissingDirectory_ThrowsAndCreatesNothing()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "missing", "data.txt");

        Assert.ThrowsAny<Exception>(() => PrivateFile.WriteAtomic(path, Bytes("content")));

        Assert.Empty(Directory.GetFileSystemEntries(home.Root));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void WriteAtomic_NewFile_HasMode0600()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "data.txt");

        PrivateFile.WriteAtomic(path, Bytes("content"));

        Assert.Equal(OwnerReadWrite, File.GetUnixFileMode(path));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void WriteAtomic_ExistingWorldReadableFile_ResultHasMode0600()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "data.txt");
        File.WriteAllText(path, "old");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);

        PrivateFile.WriteAtomic(path, Bytes("new"));

        Assert.Equal(OwnerReadWrite, File.GetUnixFileMode(path));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void EnsureDirectory_NestedMissingPath_CreatesEachLevelWithMode0700()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var leaf = Path.Combine(home.Root, "a", "b");

        PrivateFile.EnsureDirectory(leaf);

        Assert.Equal(OwnerAll, File.GetUnixFileMode(leaf));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void EnsureDirectory_ExistingOpenDirectory_ChangesItToMode0700()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "open");
        Directory.CreateDirectory(path);
        File.SetUnixFileMode(path, (UnixFileMode)0b111_101_101);

        PrivateFile.EnsureDirectory(path);

        Assert.Equal(OwnerAll, File.GetUnixFileMode(path));
    }

    [Fact]
    public void EnsureDirectory_ExistingDirectory_KeepsItsFiles()
    {
        using var home = new DaemonTestHome();
        var file = Path.Combine(home.Root, "keep.txt");
        File.WriteAllText(file, "kept");

        PrivateFile.EnsureDirectory(home.Root);

        Assert.Equal("kept", File.ReadAllText(file));
    }

    [Fact]
    public void WriteAtomic_EmptyData_CreatesAnEmptyFile()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "empty.bin");

        PrivateFile.WriteAtomic(path, ReadOnlySpan<byte>.Empty);

        Assert.Equal(0, new FileInfo(path).Length);
        Assert.Equal([path], Directory.GetFiles(home.Root));
    }

    [Fact]
    public void EnsureDirectory_PathIsAnExistingFile_Throws()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "plain");
        File.WriteAllText(path, "x");

        Assert.ThrowsAny<IOException>(() => PrivateFile.EnsureDirectory(path));
        Assert.Equal("x", File.ReadAllText(path));
    }
}
