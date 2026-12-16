using System.Diagnostics;
using Dg.Daemon.Assets;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetFilesTests : IDisposable
{
    private const string Session = "6b0f1e2d-3c4a-4b5c-8d6e-7f8091a2b3c4";
    private const string Asset = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
    private static readonly byte[] Bytes = [1, 2, 3, 4];

    private readonly string _base = Directory.CreateTempSubdirectory("dg-asset-files-").FullName;

    private string Root => Path.Combine(_base, "dg-assets");

    public void Dispose() => Directory.Delete(_base, recursive: true);

    private string StageReal()
    {
        var dir = Directory.CreateDirectory(Path.Combine(Root, Session)).FullName;
        var file = Path.Combine(dir, Asset);
        File.WriteAllBytes(file, Bytes);
        return file;
    }

    private static void SkipOnWindows() => Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks and FIFOs are POSIX here");

    [Fact]
    public void Resolve_OfAStagedFile_ReturnsItsPath()
    {
        var file = StageReal();

        Assert.Equal(file, AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void Resolve_OfASymlinkLeaf_IsUnsafe()
    {
        SkipOnWindows();
        var file = StageReal();
        var outside = Path.Combine(_base, "outside.bin");
        File.WriteAllBytes(outside, Bytes);
        File.Delete(file);
        File.CreateSymbolicLink(file, outside);

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Theory]
    [InlineData("../escape")]
    [InlineData("..")]
    public void Resolve_WithATraversalInTheStoredName_IsUnsafe(string storedName)
    {
        StageReal();

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, storedName));
    }

    [Theory]
    [InlineData("../dg-assets")]
    [InlineData("..")]
    public void Resolve_WithATraversalInTheSessionId_IsUnsafe(string sessionId)
    {
        StageReal();

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, sessionId, Asset));
    }

    [Fact]
    public void Resolve_ThroughASymlinkedSessionDirectory_IsUnsafe()
    {
        SkipOnWindows();
        var outside = Directory.CreateDirectory(Path.Combine(_base, "outside")).FullName;
        File.WriteAllBytes(Path.Combine(outside, Asset), Bytes);
        Directory.CreateDirectory(Root);
        Directory.CreateSymbolicLink(Path.Combine(Root, Session), outside);

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void Resolve_ThroughASessionDirectoryLinkedToASibling_IsUnsafe()
    {
        SkipOnWindows();
        var sibling = Directory.CreateDirectory(Path.Combine(Root, "sibling")).FullName;
        File.WriteAllBytes(Path.Combine(sibling, Asset), Bytes);
        Directory.CreateSymbolicLink(Path.Combine(Root, Session), sibling);

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void Resolve_UnderASymlinkedRoot_IsUnsafe()
    {
        SkipOnWindows();
        var real = Directory.CreateDirectory(Path.Combine(_base, "real-root")).FullName;
        Directory.CreateDirectory(Path.Combine(real, Session));
        File.WriteAllBytes(Path.Combine(real, Session, Asset), Bytes);
        Directory.CreateSymbolicLink(Root, real);

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void Resolve_UnderARelativeRoot_IsUnsafe()
    {
        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve("relative/dg-assets", Session, Asset));
    }

    [Fact]
    public void Resolve_OfADirectoryLeaf_IsUnsafe()
    {
        Directory.CreateDirectory(Path.Combine(Root, Session, Asset));

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void Resolve_OfAFifoLeaf_IsUnsafeWithoutOpeningIt()
    {
        SkipOnWindows();
        Directory.CreateDirectory(Path.Combine(Root, Session));
        using (var mkfifo = Process.Start("mkfifo", [Path.Combine(Root, Session, Asset)])!)
            mkfifo.WaitForExit();

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void Resolve_OfANeverStagedName_IsMissing()
    {
        Directory.CreateDirectory(Path.Combine(Root, Session));

        Assert.Throws<AssetMissingException>(() => AssetFiles.Resolve(Root, Session, Asset));
    }

    [Fact]
    public void OpenRead_OfAResolvedFile_ReadsTheStagedBytes()
    {
        StageReal();

        using var stream = AssetFiles.OpenRead(AssetFiles.Resolve(Root, Session, Asset), Asset);
        var read = new byte[stream.Length];
        stream.ReadExactly(read);

        Assert.True(stream.CanSeek);
        Assert.Equal(Bytes, read);
    }

    [Fact]
    public void OpenRead_OfASymlink_IsUnsafe()
    {
        SkipOnWindows();
        var file = StageReal();
        var link = Path.Combine(Root, Session, "link");
        File.CreateSymbolicLink(link, file);

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.OpenRead(link, "link"));
    }

    [Fact]
    public void OpenRead_OfADirectorySwappedInAfterResolve_IsUnsafe()
    {
        SkipOnWindows();
        var file = StageReal();
        var path = AssetFiles.Resolve(Root, Session, Asset);
        File.Delete(file);
        Directory.CreateDirectory(file);

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.OpenRead(path, Asset));
    }

    [Fact]
    public void OpenRead_OfAPathWhoseLeafIsADirectory_IsUnsafe()
    {
        SkipOnWindows();
        var leaf = Directory.CreateDirectory(Path.Combine(Root, Session, Asset)).FullName;

        Assert.Throws<AssetPathUnsafeException>(() => AssetFiles.OpenRead(leaf, Asset));
    }

    [Fact]
    public void Stage_OverASymlinkPlantedAtTheStagingPath_IsRefusedAndWritesNothingThroughIt()
    {
        SkipOnWindows();
        var target = Path.Combine(_base, "target.bin");
        Directory.CreateDirectory(Path.Combine(Root, Session));
        File.CreateSymbolicLink(Path.Combine(Root, Session, Asset), target);

        Assert.ThrowsAny<IOException>(() => AssetFiles.Stage(Root, Session, Asset, Bytes));
        Assert.False(File.Exists(target));
    }

    [Fact]
    public void Stage_WritesTheWholeBufferAsOneFile()
    {
        AssetFiles.Stage(Root, Session, Asset, [9, 9, 1, 2, 3, 4]);

        Assert.Equal([9, 9, 1, 2, 3, 4], File.ReadAllBytes(Path.Combine(Root, Session, Asset)));
    }

    [Fact]
    public void RootIfOwned_OfASymlinkedRoot_IsNull()
    {
        SkipOnWindows();
        var real = Directory.CreateDirectory(Path.Combine(_base, "real-root")).FullName;
        Directory.CreateSymbolicLink(Root, real);

        Assert.Null(AssetFiles.RootIfOwned(Root));
    }
}
