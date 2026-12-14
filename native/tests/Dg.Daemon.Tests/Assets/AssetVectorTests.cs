using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Crypto;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetVectorTests
{
    private static readonly JsValue Fixture = FixtureJson.Load("assets", "stored-asset.json");

    private static string SessionId => Fixture.Text("sessionId");

    private static string AssetId => Fixture.Text("assetId");

    [Fact]
    public void BytesAad_EqualsTheBunVectorByteForByte()
    {
        Assert.Equal(Encoding.UTF8.GetBytes(Fixture.Text("aadBytes")), DaemonDb.AssetBytesAad(SessionId, AssetId));
    }

    [Fact]
    public void FilenameAad_EqualsTheBunVectorByteForByte()
    {
        Assert.Equal(Encoding.UTF8.GetBytes(Fixture.Text("aadFilename")), DaemonDb.AssetFilenameAad(SessionId, AssetId, 1));
    }

    [Fact]
    public void OpenAssetFile_OfTheBunStagedFile_GivesThePlaintext()
    {
        using var box = new CipherBox(Fixture.Bytes("dataKey"), ScriptedRandom.Counting());
        var file = Fixture.Bytes("file");

        var plaintext = DaemonDb.OpenAssetFile(box, SessionId, AssetId, file);

        Assert.Equal(Fixture.Bytes("plaintext"), plaintext.ToArray());
    }

    [Fact]
    public void FilenameEnvelope_OfTheBunRow_OpensToTheFilename()
    {
        using var box = new CipherBox(Fixture.Bytes("dataKey"), ScriptedRandom.Counting());

        var filename = box.DecryptText(
            Fixture.Bytes("filenameCiphertext"),
            Fixture.Bytes("filenameIv"),
            Fixture.Bytes("filenameTag"),
            DaemonDb.AssetFilenameAad(SessionId, AssetId, 1)
        );

        Assert.Equal(Fixture.Text("filename"), filename);
    }

    [Fact]
    public void SealAssetBytes_WithTheBunIv_WritesTheSameStagedFileBytes()
    {
        var expected = Fixture.Bytes("file");
        using var box = new CipherBox(Fixture.Bytes("dataKey"), ScriptedRandom.Replay([expected[..CipherBox.NonceBytes]], []));
        var header = new byte[DaemonDb.AssetHeaderBytes];
        var data = Fixture.Bytes("plaintext");

        DaemonDb.SealAssetBytes(box, SessionId, AssetId, header, data);

        Assert.Equal(expected, (byte[])[.. header, .. data]);
    }

    [Fact]
    public void OpenAssetFile_WithAFlippedCiphertextByte_FailsAuthentication()
    {
        using var box = new CipherBox(Fixture.Bytes("dataKey"), ScriptedRandom.Counting());
        var file = Fixture.Bytes("file");
        file[^1] ^= 0x01;

        Assert.Throws<EnvelopeException>(() => DaemonDb.OpenAssetFile(box, SessionId, AssetId, file).ToArray());
    }
}
