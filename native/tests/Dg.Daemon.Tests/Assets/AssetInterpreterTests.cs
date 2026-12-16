using Dg.Daemon.Assets;
using Dg.Daemon.Log;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetInterpreterTests : IDisposable
{
    private const string Session = "6b0f1e2d-3c4a-4b5c-8d6e-7f8091a2b3c4";
    private const string Asset = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

    private readonly StoreHome _home = new();
    private readonly StoreRig _rig;
    private readonly DaemonLogger _logger;

    public AssetInterpreterTests()
    {
        _rig = StoreRig.Open(_home);
        _logger = new DaemonLogger(_home.Paths.LogDir, _rig.Time);
    }

    public void Dispose()
    {
        _logger.FlushAsync().GetAwaiter().GetResult();
        _rig.Dispose();
        _home.Dispose();
    }

    private string Root => Path.Combine(_home.Paths.AssetsDir, AssetFiles.Leaf);

    private AssetInterpreter Interpreter(bool ownsRoot = true) =>
        new(_rig.Interpreter, _logger, _home.Paths.DaemonConfigPath, _home.Paths.AssetsDir, ownsRoot);

    private IDaemonMessage? Run(IDaemonEffect effect, bool ownsRoot = true) => Interpreter(ownsRoot).Run(effect, new NullPoster());

    private string LogText()
    {
        _logger.FlushAsync().GetAwaiter().GetResult();
        return Directory.Exists(_home.Paths.LogDir) ? string.Concat(Directory.GetFiles(_home.Paths.LogDir).Select(SharedFile.ReadAllText)) : "";
    }

    private string? DeletedAt(string session, string asset)
    {
        using var raw = RawDb.Open(_home.Paths.DbPath);
        return RawDb.Scalar(raw, $"SELECT deleted_at FROM assets WHERE session_id = '{session}' AND id = '{asset}'") as string;
    }

    private static byte[] WithHeadroom(byte[] bytes) => [.. new byte[DaemonDb.AssetHeaderBytes], .. bytes];

    private StoreAsset Store(string filename, byte[] bytes) =>
        new(1, Session, Asset, filename, WithHeadroom(bytes), DaemonDb.AssetHeaderBytes, _rig.Now);

    private AssetStored Upload(byte[] bytes) => Assert.IsType<AssetStored>(Run(Store("picture.png", bytes)));

    [Fact]
    public void StoreAsset_OverTheCap_LeavesNoRowAndNoFile()
    {
        var bytes = new byte[RepoPaths.ChatLimit("CHAT_MAX_ASSET_BYTES") + 1];

        var failed = Assert.IsType<AssetStoreFailed>(Run(Store("big.bin", bytes)));

        Assert.True(failed.TooLarge);
        Assert.Null(_rig.Interpreter.GetAsset(Session, Asset));
        Assert.False(File.Exists(Path.Combine(Root, Session, Asset)));
    }

    [Fact]
    public void StoreThenServe_RoundTripsTheBytesAndTheFilename()
    {
        Upload([1, 2, 3]);

        var served = Assert.IsType<AssetResolved>(Run(new ServeAsset(2, Session, Asset, SessionActive: true)));

        Assert.Equal(AssetServeStatus.Ok, served.Status);
        Assert.Equal([1, 2, 3], served.Bytes.ToArray());
        Assert.Equal("picture.png", served.Filename);
    }

    [Fact]
    public void Serve_WhenTheStagedLeafIsADirectory_AnswersUnsafePathNotCorrupt()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "directory leaf handling is POSIX here");
        Upload([1, 2, 3]);
        var leaf = Path.Combine(Root, Session, Asset);
        File.Delete(leaf);
        Directory.CreateDirectory(leaf);

        var served = Assert.IsType<AssetResolved>(Run(new ServeAsset(2, Session, Asset, SessionActive: true)));

        Assert.Equal(AssetServeStatus.UnsafePath, served.Status);
    }

    [Fact]
    public void PruneSessionAssets_WhenTheRootIsAFile_StillMarksTheRowsDeleted()
    {
        Upload([1, 2, 3]);
        Directory.Delete(Root, recursive: true);
        File.WriteAllText(Root, "in the way");

        Run(new PruneSessionAssets(Session, _rig.Now));

        Assert.Equal("deleted", _rig.Interpreter.GetAsset(Session, Asset)!.State);
    }

    [Fact]
    public void PruneSessionAssets_WhenTheDirectoryCannotBeRemoved_LogsTheBunTextAndReturnsNoFailure()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows() || Environment.UserName == "root", "needs POSIX permissions and a non-root user");
        Upload([1, 2, 3]);
        var locked = Directory.CreateDirectory(Path.Combine(Root, Session, "locked")).FullName;
        File.WriteAllText(Path.Combine(locked, "inner.bin"), "x");
        AssetRig.SetMode(locked, UnixFileMode.None);
        try
        {
            var result = Run(new PruneSessionAssets(Session, _rig.Now));

            Assert.Null(result);
            Assert.Contains($"asset cleanup for session {Session} failed: ", LogText(), StringComparison.Ordinal);
        }
        finally
        {
            AssetRig.SetMode(locked, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    [Fact]
    public void SweepStagedAssets_ThroughASymlinkedRoot_LeavesTheLinkTargetUntouched()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "symlinks need privileges on Windows");
        var real = Directory.CreateDirectory(Path.Combine(_home.Root, "real-root")).FullName;
        var orphan = Directory.CreateDirectory(Path.Combine(real, AssetRig.Uuid)).FullName;
        Directory.CreateDirectory(_home.Paths.AssetsDir);
        Directory.CreateSymbolicLink(Root, real);

        Run(new SweepStagedAssets(_rig.Now));

        Assert.True(Directory.Exists(orphan));
    }

    [Fact]
    public void SweepStagedAssets_WhenAnotherDaemonOwnsTheRoot_LogsTheBunWarningAndRemovesNothing()
    {
        var orphan = Directory.CreateDirectory(Path.Combine(Root, AssetRig.Uuid)).FullName;

        Run(new SweepStagedAssets(_rig.Now), ownsRoot: false);

        Assert.True(Directory.Exists(orphan));
        Assert.Contains(AssetInterpreter.SweepSkippedText, LogText(), StringComparison.Ordinal);
    }

    [Fact]
    public void DeleteStagedAsset_FromARelaySettle_MarksTheRowDeletedAndRemovesTheFile()
    {
        Upload([1, 2, 3]);

        var at = _rig.Now.AddDays(-400).AddMilliseconds(123);

        Run(new Dg.Daemon.Relay.DeleteStagedAsset(Session, Asset, at));

        Assert.Equal("deleted", _rig.Interpreter.GetAsset(Session, Asset)!.State);
        Assert.Equal(DaemonDb.Iso(at), DeletedAt(Session, Asset));
        Assert.False(File.Exists(Path.Combine(Root, Session, Asset)));
        Assert.True(Directory.Exists(Path.Combine(Root, Session)));
    }

    [Fact]
    public void DeleteAsset_WithANonFlatId_AnswersNotOk()
    {
        var deleted = Assert.IsType<AssetDeleted>(Run(new DeleteAsset(3, Session, "a/b", _rig.Now)));

        Assert.False(deleted.Ok);
    }

    [Fact]
    public void SetAssetDirectory_WithAnEmbeddedNullByte_RefusesAndLeavesTheConfigUnchanged()
    {
        var parent = Path.GetDirectoryName(_home.Paths.AssetsDir)!;
        Directory.CreateDirectory(parent);
        var before = File.Exists(_home.Paths.DaemonConfigPath) ? File.ReadAllText(_home.Paths.DaemonConfigPath) : null;

        var answered = Assert.IsType<AssetDirectoryAnswered>(Run(new SetAssetDirectory(4, Session, parent + "\0suffix")));

        Assert.Null(answered.Value);
        Assert.Equal("not a directory: path must not contain null bytes", answered.Error);
        Assert.Equal(before, File.Exists(_home.Paths.DaemonConfigPath) ? File.ReadAllText(_home.Paths.DaemonConfigPath) : null);
    }

    [Fact]
    public void Invalid_OfAPathWithAnEmbeddedNullByteUnderARealWritableParent_RefusesBeforeTheNativeCalls()
    {
        var parent = Path.GetDirectoryName(_home.Paths.AssetsDir)!;
        Directory.CreateDirectory(parent);

        var reason = AssetDirectory.Invalid(parent + "\0suffix");

        Assert.StartsWith("not a directory:", reason, StringComparison.Ordinal);
        Assert.False(Directory.Exists(parent + "suffix"));
    }
}
