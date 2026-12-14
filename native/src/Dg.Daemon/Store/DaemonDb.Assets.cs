using Dg.Daemon.Crypto;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Store;

internal sealed record RawAssetRow(string Id, string SessionId, Envelope Filename, string ContentType, long ByteLength, string State);

public sealed class AssetTooLargeException(long byteLength)
    : Exception($"asset of {byteLength} bytes exceeds CHAT_MAX_ASSET_BYTES ({ChatFormat.MaxAssetBytes})");

public sealed partial class DaemonDb
{
    public const string AssetBytesDomain = "asset-bytes";
    public const string AssetFilenameDomain = "asset-filename";
    public const int AssetBytesFormatVersion = 2;
    public const int AssetHeaderBytes = CipherBox.NonceBytes + CipherBox.TagBytes;

    public static byte[] AssetBytesAad(string sessionId, string assetId) =>
        Aad.Build(AssetBytesDomain, sessionId, assetId, AssetBytesFormatVersion);

    public static byte[] AssetFilenameAad(string sessionId, string assetId, int formatVersion) =>
        Aad.Build(AssetFilenameDomain, sessionId, assetId, formatVersion);

    /// <summary>Encrypts <paramref name="data"/> in place and writes the IV and tag into <paramref name="header"/>.</summary>
    public static void SealAssetBytes(CipherBox box, string sessionId, string assetId, Span<byte> header, Span<byte> data)
    {
        ArgumentNullException.ThrowIfNull(box);
        box.SealInPlace(data, header[..CipherBox.NonceBytes], header[CipherBox.NonceBytes..AssetHeaderBytes], AssetBytesAad(sessionId, assetId));
    }

    /// <summary>Decrypts a staged <c>iv|tag|ciphertext</c> file in place and returns the plaintext range.</summary>
    public static Span<byte> OpenAssetFile(CipherBox box, string sessionId, string assetId, Span<byte> file)
    {
        ArgumentNullException.ThrowIfNull(box);
        var plaintext = file[AssetHeaderBytes..];
        box.OpenInPlace(plaintext, file[..CipherBox.NonceBytes], file[CipherBox.NonceBytes..AssetHeaderBytes], AssetBytesAad(sessionId, assetId));
        return plaintext;
    }

    internal void InsertAsset(string sessionId, string assetId, DateTimeOffset at, Envelope filename, string contentType, long byteLength)
    {
        if (byteLength > ChatFormat.MaxAssetBytes)
            throw new AssetTooLargeException(byteLength);
        Immediate(() =>
        {
            EnsureSessionRowCore(sessionId, at);
            return Run(
                """
                INSERT INTO assets (id, session_id, created_at, filename_ciphertext, filename_iv, filename_tag, content_type, byte_length, deleted_at, state)
                VALUES ($id, $sessionId, $createdAt, $ciphertext, $iv, $tag, $contentType, $byteLength, NULL, 'active')
                """,
                ("$id", assetId),
                ("$sessionId", sessionId),
                ("$createdAt", Iso(at)),
                ("$ciphertext", filename.Ciphertext),
                ("$iv", filename.Nonce),
                ("$tag", filename.Tag),
                ("$contentType", contentType),
                ("$byteLength", byteLength)
            );
        });
    }

    internal RawAssetRow? GetAsset(string sessionId, string assetId)
    {
        using var command = Command(
            """
            SELECT id, session_id, filename_ciphertext, filename_iv, filename_tag, content_type, byte_length, state
            FROM assets WHERE id = $id AND session_id = $sessionId
            """,
            ("$id", assetId),
            ("$sessionId", sessionId)
        );
        using var reader = command.ExecuteReader();
        return reader.Read()
            ? new RawAssetRow(
                reader.GetString(0),
                reader.GetString(1),
                new Envelope(Blob(reader, 2), Blob(reader, 3), Blob(reader, 4)),
                reader.GetString(5),
                reader.GetInt64(6),
                reader.GetString(7)
            )
            : null;
    }

    internal int PruneSessionAssets(string sessionId, DateTimeOffset at) =>
        Run(
            "UPDATE assets SET state = 'deleted', deleted_at = $at WHERE session_id = $sessionId AND state = 'active'",
            ("$at", Iso(at)),
            ("$sessionId", sessionId)
        );

    internal int DeleteAsset(string sessionId, string assetId, DateTimeOffset at) =>
        Run(
            "UPDATE assets SET state = 'deleted', deleted_at = $at WHERE session_id = $sessionId AND id = $id AND state = 'active'",
            ("$at", Iso(at)),
            ("$sessionId", sessionId),
            ("$id", assetId)
        );
}
