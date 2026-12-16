using System.Security.Cryptography;
using Dg.Daemon.Crypto;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Rig;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetStoreTests : IDisposable
{
    private const string Session = "6b0f1e2d-3c4a-4b5c-8d6e-7f8091a2b3c4";
    private const string Other = "0d9c8b7a-6f5e-4d3c-8b2a-1f0e9d8c7b6a";
    private const string Asset = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";

    private readonly StoreHome _home = new();
    private readonly StoreRig _rig;

    public AssetStoreTests() => _rig = StoreRig.Open(_home);

    public void Dispose()
    {
        _rig.Dispose();
        _home.Dispose();
    }

    private StoreInterpreter Store => _rig.Interpreter;

    private void Insert(string sessionId, string assetId, string filename = "photo.png", long length = 10) =>
        Store.InsertAsset(sessionId, assetId, filename, "image/png", length, _rig.Now);

    private static CipherBox FreshBox() => new(RandomNumberGenerator.GetBytes(32), SystemRandomSource.Instance);

    [Fact]
    public void InsertAsset_ThenGetAsset_RoundTripsTheRowInStateActive()
    {
        Insert(Session, Asset, "holiday photo.png", 1234);

        Assert.Equal(new AssetRow(Asset, Session, "holiday photo.png", "image/png", 1234, "active"), Store.GetAsset(Session, Asset));
    }

    [Fact]
    public void GetAsset_UnderAnotherSession_FindsNothing()
    {
        Insert(Session, Asset);

        Assert.Null(Store.GetAsset(Other, Asset));
    }

    [Fact]
    public void PruneSessionAssets_MarksOnlyThatSessionsActiveRowsDeleted()
    {
        Insert(Session, Asset);
        Insert(Other, "b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d");

        Store.Db.PruneSessionAssets(Session, _rig.Now);

        Assert.Equal("deleted", Store.GetAsset(Session, Asset)!.State);
        Assert.Equal("active", Store.GetAsset(Other, "b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d")!.State);
        using var db = RawDb.Open(_home.DbPath);
        Assert.Equal(1, RawDb.Count(db, $"SELECT COUNT(*) FROM assets WHERE id = '{Asset}' AND deleted_at IS NOT NULL"));
    }

    [Fact]
    public void InsertAsset_OverTheCap_ThrowsAndInsertsNoRow()
    {
        Assert.Throws<AssetTooLargeException>(() => Insert(Session, Asset, length: RepoPaths.ChatLimit("CHAT_MAX_ASSET_BYTES") + 1));

        using var db = RawDb.Open(_home.DbPath);
        Assert.Equal(0, RawDb.Count(db, "SELECT COUNT(*) FROM assets"));
    }

    [Fact]
    public void SealThenOpen_ForTheSameSessionAndId_RoundTripsTheBytes()
    {
        byte[] plaintext = [0, 1, 2, 250, 251, 252];
        var file = new byte[DaemonDb.AssetHeaderBytes + plaintext.Length];
        plaintext.CopyTo(file, DaemonDb.AssetHeaderBytes);

        Store.SealAssetBytes(Session, Asset, file.AsSpan(0, DaemonDb.AssetHeaderBytes), file.AsSpan(DaemonDb.AssetHeaderBytes));

        Assert.Equal(plaintext, Store.OpenAssetFile(Session, Asset, file).ToArray());
    }

    [Fact]
    public void OpenAssetFile_SealedUnderFormatVersionOne_FailsAuthentication()
    {
        using var box = FreshBox();
        var file = new byte[DaemonDb.AssetHeaderBytes + 4];
        box.SealInPlace(file.AsSpan(DaemonDb.AssetHeaderBytes), file.AsSpan(0, 12), file.AsSpan(12, 16), Aad.Build(DaemonDb.AssetBytesDomain, Session, Asset, 1));

        Assert.Throws<EnvelopeException>(() => DaemonDb.OpenAssetFile(box, Session, Asset, file).ToArray());
    }

    [Fact]
    public void OpenAssetFile_UnderAnotherAssetId_FailsAuthentication()
    {
        using var box = FreshBox();
        var file = new byte[DaemonDb.AssetHeaderBytes + 4];
        DaemonDb.SealAssetBytes(box, Session, Asset, file.AsSpan(0, DaemonDb.AssetHeaderBytes), file.AsSpan(DaemonDb.AssetHeaderBytes));

        Assert.Throws<EnvelopeException>(() => DaemonDb.OpenAssetFile(box, Session, "b1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d", file).ToArray());
    }

    [Fact]
    public void FilenameEnvelope_DoesNotOpenAsAssetBytes()
    {
        using var box = FreshBox();
        var name = box.EncryptRecord("photo.png", DaemonDb.AssetFilenameAad(Session, Asset, 1));
        byte[] file = [.. name.Nonce, .. name.Tag, .. name.Ciphertext];

        Assert.Throws<EnvelopeException>(() => DaemonDb.OpenAssetFile(box, Session, Asset, file).ToArray());
    }

    [Fact]
    public void AssetsTable_RefusesAStateOutsideActiveAndDeleted()
    {
        Insert(Session, Asset);
        using var db = RawDb.Open(_home.DbPath, readOnly: false);

        Assert.Throws<SqliteException>(() => RawDb.Run(db, $"UPDATE assets SET state = 'archived' WHERE id = '{Asset}'"));
    }
}
