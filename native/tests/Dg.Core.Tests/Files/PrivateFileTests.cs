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

    [Fact]
    public void CreateNewDirectory_NewPath_CreatesAnEmptyDirectory()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "clone");

        PrivateFile.CreateNewDirectory(path);

        Assert.True(Directory.Exists(path));
        Assert.Empty(Directory.GetFileSystemEntries(path));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void CreateNewDirectory_NewPath_IsOwnerOnly()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "clone");

        PrivateFile.CreateNewDirectory(path);

        Assert.Equal(OwnerAll, File.GetUnixFileMode(path));
    }

    [Fact]
    public void CreateNewDirectory_ExistingDirectory_ThrowsDirectoryExistsAndKeepsItsContent()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "clone");
        Directory.CreateDirectory(path);
        File.WriteAllText(Path.Combine(path, "kept"), "x");

        Assert.Throws<DirectoryExistsException>(() => PrivateFile.CreateNewDirectory(path));
        Assert.Equal("x", File.ReadAllText(Path.Combine(path, "kept")));
    }

    [Fact]
    public void CreateNewDirectory_ExistingFile_ThrowsDirectoryExists()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "plain");
        File.WriteAllText(path, "x");

        Assert.Throws<DirectoryExistsException>(() => PrivateFile.CreateNewDirectory(path));
        Assert.Equal("x", File.ReadAllText(path));
    }

    [Fact]
    public void CreateNewDirectory_MissingParent_ThrowsAnIOExceptionThatIsNotDirectoryExists()
    {
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "absent", "clone");

        var error = Assert.ThrowsAny<IOException>(() => PrivateFile.CreateNewDirectory(path));

        Assert.IsNotType<DirectoryExistsException>(error);
        Assert.False(Directory.Exists(path));
    }

    private const int Racers = 16;

    private static Exception?[] RaceOnOnePath(string path)
    {
        var outcomes = new Exception?[Racers];
        using var barrier = new Barrier(Racers);
        var threads = new Thread[Racers];
        for (var i = 0; i < Racers; i++)
        {
            var slot = i;
            threads[i] = new Thread(() =>
            {
                barrier.SignalAndWait();
                try
                {
                    PrivateFile.CreateNewDirectory(path);
                }
                catch (Exception failure)
                {
                    outcomes[slot] = failure;
                }
            });
            threads[i].Start();
        }
        foreach (var thread in threads)
            thread.Join();
        return outcomes;
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void CreateNewDirectory_SixteenParallelCallersOnOnePath_ExactlyOneSucceedsAndTheRestGetDirectoryExists()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "clone");

        var outcomes = RaceOnOnePath(path);

        Assert.Single(outcomes, outcome => outcome is null);
        Assert.Equal(Racers - 1, outcomes.Count(outcome => outcome is DirectoryExistsException));
        Assert.Equal(OwnerAll, File.GetUnixFileMode(path));
        Assert.Empty(Directory.GetFileSystemEntries(path));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void CreateNewDirectory_ExistingEmptyDirectory_ThrowsDirectoryExists()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        using var home = new DaemonTestHome();
        var path = Directory.CreateDirectory(Path.Combine(home.Root, "empty")).FullName;

        Assert.Throws<DirectoryExistsException>(() => PrivateFile.CreateNewDirectory(path));
        Assert.Empty(Directory.GetFileSystemEntries(path));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void CreateNewDirectory_DanglingSymlinkAtThePath_ThrowsDirectoryExistsAndLeavesTheLink()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlink semantics of Unix");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "link");
        var target = Path.Combine(home.Root, "nowhere");
        File.CreateSymbolicLink(path, target);

        Assert.Throws<DirectoryExistsException>(() => PrivateFile.CreateNewDirectory(path));
        Assert.Equal(target, new FileInfo(path).LinkTarget);
        Assert.False(Path.Exists(target));
    }

    [Fact]
    public void CreateNewDirectory_SixteenParallelCallersOnOnePathOnWindows_ExactlyOneSucceedsAndTheRestGetDirectoryExists()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "Windows CreateDirectoryW twin; CI-pending off Windows");
        using var home = new DaemonTestHome();
        var path = Path.Combine(home.Root, "clone");

        var outcomes = RaceOnOnePath(path);

        Assert.Single(outcomes, outcome => outcome is null);
        Assert.Equal(Racers - 1, outcomes.Count(outcome => outcome is DirectoryExistsException));
        Assert.Throws<DirectoryExistsException>(() => PrivateFile.CreateNewDirectory(path));
    }
}
