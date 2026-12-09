using Dg.Phone.Vault;

namespace Dg.Phone.Tests.Vault;

public sealed class ReceiveStorageTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-receive-storage-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    [Fact]
    public void Full_FilesAndVaultPlusNewBytesPastTheCap_IsTrue()
    {
        Write("files", "a", ReceiveStorage.FilesByteCap / 2);
        Write("vault", "b", ReceiveStorage.FilesByteCap / 2 - 10);

        Assert.False(ReceiveStorage.Full(_root, 10));
        Assert.True(ReceiveStorage.Full(_root, 11));
    }

    [Fact]
    public void Full_MissingDirectories_CountsOnlyTheNewBytes()
    {
        Assert.False(ReceiveStorage.Full(_root, ReceiveStorage.FilesByteCap));
        Assert.True(ReceiveStorage.Full(_root, ReceiveStorage.FilesByteCap + 1));
    }

    [Fact]
    public void DirBytes_Symlink_CountsTheTargetTextNotTheTargetSize()
    {
        var dir = Path.Join(_root, "files");
        Directory.CreateDirectory(dir);
        Write("files", "real", 1_000);
        File.CreateSymbolicLink(Path.Join(dir, "link"), Path.Join(dir, "real"));

        var expected = 1_000 + System.Text.Encoding.UTF8.GetByteCount(Path.Join(dir, "real"));

        Assert.Equal(expected, ReceiveStorage.DirBytes(dir));
    }

    private void Write(string dir, string name, long bytes)
    {
        Directory.CreateDirectory(Path.Join(_root, dir));
        using var stream = new FileStream(Path.Join(_root, dir, name), FileMode.Create);
        stream.SetLength(bytes);
    }
}
