namespace Dg.Daemon.Store;

internal sealed record AssetRow(string Id, string SessionId, string Filename, string ContentType, long ByteLength, string State);

public sealed partial class StoreInterpreter
{
    internal void SealAssetBytes(string sessionId, string assetId, Span<byte> header, Span<byte> data) =>
        DaemonDb.SealAssetBytes(_box, sessionId, assetId, header, data);

    internal Span<byte> OpenAssetFile(string sessionId, string assetId, Span<byte> file) =>
        DaemonDb.OpenAssetFile(_box, sessionId, assetId, file);

    internal void InsertAsset(string sessionId, string assetId, string filename, string contentType, long byteLength, DateTimeOffset at)
    {
        if (byteLength > Wire.ChatFormat.MaxAssetBytes)
            throw new AssetTooLargeException(byteLength);
        var sealedName = _box.EncryptRecord(filename, DaemonDb.AssetFilenameAad(sessionId, assetId, _formatVersion));
        Db.InsertAsset(sessionId, assetId, at, sealedName, contentType, byteLength);
    }

    internal AssetRow? GetAsset(string sessionId, string assetId)
    {
        if (Db.GetAsset(sessionId, assetId) is not { } row)
            return null;
        var filename = _box.DecryptText(
            row.Filename.Ciphertext,
            row.Filename.Nonce,
            row.Filename.Tag,
            DaemonDb.AssetFilenameAad(sessionId, assetId, _formatVersion)
        );
        return new AssetRow(row.Id, row.SessionId, filename, row.ContentType, row.ByteLength, row.State);
    }
}
