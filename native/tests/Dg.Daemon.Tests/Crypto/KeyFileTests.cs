using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class KeyFileTests : IDisposable
{
    private static readonly JsValue Texts = FixtureJson.Load("crypto", "key-resolution.json");

    private readonly string _root = Directory.CreateTempSubdirectory("dg-key-file-").FullName;

    private string KeyPath => Path.Combine(_root, "key");

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private static byte[] Kek(byte seed)
    {
        var kek = new byte[32];
        Array.Fill(kek, seed);
        return kek;
    }

    [Fact]
    public void Mint_NewPath_WritesTheKekKeyIdAndFormatVersionAsBunJson()
    {
        var kek = Kek(7);

        var written = KeyFile.Mint(KeyPath, kek, "fingerprint-a");

        Assert.Equal(Convert.ToBase64String(kek), written.KeyBase64.Reveal());
        Assert.Equal("fingerprint-a", written.KeyId);
        Assert.Equal(
            $"{{\"keyBase64\":\"{Convert.ToBase64String(kek)}\",\"keyId\":\"fingerprint-a\",\"formatVersion\":{written.FormatVersion}}}",
            Encoding.UTF8.GetString(File.ReadAllBytes(KeyPath))
        );
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Mint_NewPath_CreatesTheFileAtModeZeroSixHundred()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "file modes do not apply on Windows");

        KeyFile.Mint(KeyPath, Kek(1), "fingerprint-a");

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(KeyPath));
    }

    [Fact]
    public void Mint_ExistingFile_RereadsItAndNeverOverwrites()
    {
        var original = Kek(2);
        KeyFile.Mint(KeyPath, original, "original-id");
        var before = File.ReadAllBytes(KeyPath);

        var second = KeyFile.Mint(KeyPath, Kek(3), "clobber-id");

        Assert.Equal("original-id", second.KeyId);
        Assert.Equal(Convert.ToBase64String(original), second.KeyBase64.Reveal());
        Assert.Equal(before, File.ReadAllBytes(KeyPath));
    }

    [Fact]
    public void Read_MintedFile_ReturnsTheMintedFields()
    {
        var kek = Kek(4);
        KeyFile.Mint(KeyPath, kek, "fingerprint-b");

        var read = KeyFile.Read(KeyPath);

        Assert.Equal(Convert.ToBase64String(kek), read.KeyBase64.Reveal());
        Assert.Equal("fingerprint-b", read.KeyId);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Read_ModeDriftedFromZeroSixHundred_RefusesWithTheBunText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "file modes do not apply on Windows");
        KeyFile.Mint(KeyPath, Kek(5), "fingerprint-c");
        File.SetUnixFileMode(KeyPath, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.GroupRead | UnixFileMode.OtherRead);
        var expected = Texts.At("keyFileMode").Text("message").Replace("<PATH>", KeyPath, StringComparison.Ordinal);

        var thrown = Assert.ThrowsAny<Exception>(() => KeyFile.Read(KeyPath));

        Assert.Equal(expected, thrown.Message);
    }
}
