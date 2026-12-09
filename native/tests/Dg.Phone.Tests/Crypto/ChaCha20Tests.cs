namespace Dg.Phone.Tests.Crypto;

public sealed class ChaCha20Tests
{
    [Fact]
    public void Xor_Rfc8439Section242_MatchesPublishedCiphertextPrefix()
    {
        var key = Convert.FromHexString(
            "000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f"
        );
        var nonce = Convert.FromHexString("000000000000004a00000000");
        var plaintext =
            "Ladies and Gentlemen of the class of '99: If I could offer you only one tip for the future, sunscreen would be it."u8.ToArray();
        var output = new byte[plaintext.Length];

        ChaCha20.Xor(key, nonce, 1, plaintext, output);

        Assert.StartsWith("6e2e359a2568f98041ba0728dd0d6981", Convert.ToHexStringLower(output));
    }

    [Fact]
    public void Xor_AppendixA2Vector1_YieldsPublishedKeystream()
    {
        var output = new byte[64];

        ChaCha20.Xor(new byte[32], new byte[12], 0, new byte[64], output);

        Assert.Equal(
            "76b8e0ada0f13d90405d6ae55386bd28bdd219b8a08ded1aa836efcc8b770dc7da41597c5157488d7724e03fb8d84a376a43b8f41518a11cc387b669b2ee6586",
            Convert.ToHexStringLower(output)
        );
    }

    [Fact]
    public void Xor_AllFixtureCases_MatchNobleCiphers()
    {
        using var document = PhoneFixtures.Load("nip44/chacha20.json");
        foreach (var row in document.RootElement.GetProperty("cases").EnumerateArray())
        {
            var plaintext = row.Bytes("plaintext");
            var output = new byte[plaintext.Length];

            ChaCha20.Xor(
                row.Bytes("key"),
                row.Bytes("nonce"),
                row.GetProperty("counter").GetUInt32(),
                plaintext,
                output
            );

            Assert.Equal(row.Text("ciphertext"), Convert.ToHexStringLower(output));
        }
    }

    [Fact]
    public void Xor_InPlace_RoundTrips()
    {
        var key = new byte[32];
        key[0] = 9;
        var nonce = new byte[12];
        var data =
            "in place round trip across several blocks, longer than one sixty four byte block for sure"u8.ToArray();
        var original = data.ToArray();

        ChaCha20.Xor(key, nonce, 7, data, data);
        Assert.NotEqual(original, data);
        ChaCha20.Xor(key, nonce, 7, data, data);

        Assert.Equal(original, data);
    }

    [Theory]
    [InlineData(31, 12)]
    [InlineData(32, 11)]
    public void Xor_WrongKeyOrNonceSize_Throws(int keyLength, int nonceLength)
    {
        var buffer = new byte[4];

        Assert.Throws<ArgumentException>(() =>
            ChaCha20.Xor(new byte[keyLength], new byte[nonceLength], 0, buffer, buffer)
        );
    }
}
