using System.Security.Cryptography;

namespace Dg.Phone.Tests.Crypto;

public sealed class Nip44Tests
{
    private static System.Text.Json.JsonDocument Load() => PhoneFixtures.Load("nip44.json");

    [Fact]
    public void GetConversationKey_AllVectors_MatchAndAreSymmetric()
    {
        using var set = Load();
        foreach (var row in set.RootElement.GetProperty("conversationKeys").EnumerateArray())
        {
            var key = Nip44.GetConversationKey(row.Bytes("sec1"), row.Bytes("pub2"));

            Assert.Equal(row.Text("conversationKey"), Convert.ToHexStringLower(key));
        }
    }

    [Fact]
    public void GetConversationKey_BothDirections_Agree()
    {
        var secA = SHA256.HashData("a"u8);
        var secB = SHA256.HashData("b"u8);
        var pubA = Schnorr.GetPublicKey(secA);
        var pubB = Schnorr.GetPublicKey(secB);

        Assert.Equal(Nip44.GetConversationKey(secA, pubB), Nip44.GetConversationKey(secB, pubA));
    }

    [Fact]
    public void GetConversationKey_InvalidKeys_Throws()
    {
        var good = SHA256.HashData("a"u8);
        var pub = Schnorr.GetPublicKey(good);

        var zero = Assert.Throws<NostrCryptoException>(() => Nip44.GetConversationKey(new byte[32], pub));
        var offCurve = Assert.Throws<NostrCryptoException>(() => Nip44.GetConversationKey(good, new byte[32]));

        Assert.Equal("invalid key", zero.Message);
        Assert.Equal("invalid key", offCurve.Message);
    }

    [Fact]
    public void CalcPaddedLength_AllVectors_Match()
    {
        using var set = Load();
        foreach (var row in set.RootElement.GetProperty("paddedLengths").EnumerateArray())
            Assert.Equal(row.GetProperty("padded").GetInt32(), Nip44.CalcPaddedLength(row.GetProperty("length").GetInt32()));
    }

    [Fact]
    public void CalcPaddedLength_NonPositive_Throws() =>
        Assert.Throws<ArgumentOutOfRangeException>(() => Nip44.CalcPaddedLength(0));

    [Fact]
    public void Decrypt_AllValidVectors_ReturnPlaintext()
    {
        using var set = Load();
        foreach (var row in set.RootElement.GetProperty("encryptDecrypt").EnumerateArray())
            Assert.Equal(row.Text("plaintext"), Nip44.Decrypt(row.Text("payload"), row.Bytes("conversationKey")));
    }

    [Fact]
    public void Encrypt_FixedNonce_MatchesVectorByteForByte()
    {
        using var set = Load();
        foreach (var row in set.RootElement.GetProperty("encryptDecrypt").EnumerateArray())
            Assert.Equal(
                row.Text("payload"),
                Nip44.Encrypt(row.Text("plaintext"), row.Bytes("conversationKey"), row.Bytes("nonce"))
            );
    }

    [Fact]
    public void Decrypt_AllInvalidVectors_ThrowFixedReason()
    {
        using var set = Load();
        foreach (var row in set.RootElement.GetProperty("invalid").EnumerateArray())
        {
            var key = row.Bytes("conversationKey");
            var payload = row.Text("payload");

            var error = Assert.Throws<NostrCryptoException>(() => Nip44.Decrypt(payload, key));

            Assert.Equal(row.Text("reason"), error.Message);
        }
    }

    [Fact]
    public void Encrypt_RandomNonce_RoundTripsAndDiffers()
    {
        var key = SHA256.HashData("conversation"u8);

        var first = Nip44.Encrypt("hello \U0001F4A9", key);
        var second = Nip44.Encrypt("hello \U0001F4A9", key);

        Assert.NotEqual(first, second);
        Assert.Equal("hello \U0001F4A9", Nip44.Decrypt(first, key));
    }

    [Fact]
    public void Encrypt_EmptyPlaintext_Throws()
    {
        var error = Assert.Throws<NostrCryptoException>(() => Nip44.Encrypt("", new byte[32]));

        Assert.Equal("invalid plaintext size", error.Message);
    }

    [Fact]
    public void Decrypt_WrongConversationKey_ThrowsInvalidMac()
    {
        var payload = Nip44.Encrypt("secret", SHA256.HashData("one"u8));

        var error = Assert.Throws<NostrCryptoException>(() => Nip44.Decrypt(payload, SHA256.HashData("two"u8)));

        Assert.Equal("invalid MAC", error.Message);
    }

    [Fact]
    public void Decrypt_InvalidBase64_Throws()
    {
        var error = Assert.Throws<NostrCryptoException>(() => Nip44.Decrypt(new string('!', 140), new byte[32]));

        Assert.Equal("invalid base64", error.Message);
    }
}
