using System.Security.Cryptography;

namespace Dg.Phone.Tests.Crypto;

public sealed class SchnorrTests
{
    private static readonly byte[] SecretBytes = SHA256.HashData("secret"u8);

    [Fact]
    public void Sign_FixedAux_MatchesVectorsAndPublicKeys()
    {
        using var document = PhoneFixtures.Load("nip44/bip340.json");
        foreach (var row in document.RootElement.GetProperty("sign").EnumerateArray())
        {
            var secret = row.Bytes("secretKey");

            var signature = Schnorr.Sign(row.Bytes("message"), secret, row.Bytes("aux"));

            Assert.Equal(
                row.Text("publicKey"),
                Convert.ToHexStringLower(Schnorr.GetPublicKey(secret))
            );
            Assert.Equal(row.Text("signature"), Convert.ToHexStringLower(signature));
        }
    }

    [Fact]
    public void Verify_AllVectors_AcceptsValidAndRejectsAltered()
    {
        using var document = PhoneFixtures.Load("nip44/bip340.json");
        foreach (var row in document.RootElement.GetProperty("verify").EnumerateArray())
        {
            var expected = row.GetProperty("valid").GetBoolean();

            var actual = Schnorr.Verify(
                row.Bytes("signature"),
                row.Bytes("message"),
                row.Bytes("publicKey")
            );

            Assert.True(expected == actual, row.Text("name"));
        }
    }

    [Fact]
    public void Verify_SignedWithRandomAux_Accepts()
    {
        var secret = new byte[32];
        secret[31] = 7;
        var message = new byte[32];
        message[0] = 1;

        var signature = Schnorr.Sign(message, secret);

        Assert.True(Schnorr.Verify(signature, message, Schnorr.GetPublicKey(secret)));
    }

    [Fact]
    public void Verify_InvalidPublicKey_ReturnsFalse() =>
        Assert.False(Schnorr.Verify(new byte[64], new byte[32], new byte[32]));

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(33)]
    public void Verify_WrongSizedPublicKey_ReturnsFalse(int size)
    {
        var (signature, message, publicKey) = SignedSample();

        Assert.False(Schnorr.Verify(signature, message, Resize(publicKey, size)));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(63)]
    [InlineData(65)]
    public void Verify_WrongSizedSignature_ReturnsFalse(int size)
    {
        var (signature, message, publicKey) = SignedSample();

        Assert.False(Schnorr.Verify(Resize(signature, size), message, publicKey));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(33)]
    public void Verify_WrongSizedMessage_ReturnsFalse(int size)
    {
        var (signature, message, publicKey) = SignedSample();

        Assert.False(Schnorr.Verify(signature, Resize(message, size), publicKey));
    }

    [Fact]
    public void GetPublicKey_ZeroSecret_Throws()
    {
        var error = Assert.Throws<NostrCryptoException>(() => Schnorr.GetPublicKey(new byte[32]));

        Assert.Equal("invalid key", error.Message);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(33)]
    public void GetPublicKey_WrongSizedSecret_ThrowsInvalidKey(int size)
    {
        var error = Assert.Throws<NostrCryptoException>(() =>
            Schnorr.GetPublicKey(Resize(SecretBytes, size))
        );

        Assert.Equal("invalid key", error.Message);
    }

    [Theory]
    [InlineData(0)]
    [InlineData(31)]
    [InlineData(33)]
    public void Sign_WrongSizedSecret_ThrowsInvalidKey(int size)
    {
        var error = Assert.Throws<NostrCryptoException>(() =>
            Schnorr.Sign(new byte[32], Resize(SecretBytes, size), new byte[32])
        );

        Assert.Equal("invalid key", error.Message);
    }

    private static (byte[] Signature, byte[] Message, byte[] PublicKey) SignedSample()
    {
        var secret = new byte[32];
        secret[31] = 7;
        var message = new byte[32];
        message[0] = 1;
        return (Schnorr.Sign(message, secret), message, Schnorr.GetPublicKey(secret));
    }

    private static byte[] Resize(byte[] source, int size)
    {
        var result = new byte[size];
        source.AsSpan(0, Math.Min(size, source.Length)).CopyTo(result);
        return result;
    }
}
