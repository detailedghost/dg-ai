namespace Dg.Phone.Tests.Crypto;

public sealed class SchnorrTests
{
    [Fact]
    public void Sign_FixedAux_MatchesVectorsAndPublicKeys()
    {
        using var document = PhoneFixtures.Load("bip340.json");
        foreach (var row in document.RootElement.GetProperty("sign").EnumerateArray())
        {
            var secret = row.Bytes("secretKey");

            var signature = Schnorr.Sign(row.Bytes("message"), secret, row.Bytes("aux"));

            Assert.Equal(row.Text("publicKey"), Convert.ToHexStringLower(Schnorr.GetPublicKey(secret)));
            Assert.Equal(row.Text("signature"), Convert.ToHexStringLower(signature));
        }
    }

    [Fact]
    public void Verify_AllVectors_AcceptsValidAndRejectsAltered()
    {
        using var document = PhoneFixtures.Load("bip340.json");
        foreach (var row in document.RootElement.GetProperty("verify").EnumerateArray())
        {
            var expected = row.GetProperty("valid").GetBoolean();

            var actual = Schnorr.Verify(row.Bytes("signature"), row.Bytes("message"), row.Bytes("publicKey"));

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

    [Fact]
    public void GetPublicKey_ZeroSecret_Throws()
    {
        var error = Assert.Throws<NostrCryptoException>(() => Schnorr.GetPublicKey(new byte[32]));

        Assert.Equal("invalid key", error.Message);
    }
}
