namespace Dg.Phone.Tests.Crypto;

public sealed class Nip19Tests
{
    [Fact]
    public void EncodeAndDecode_AllVectors_MatchNostrTools()
    {
        using var document = PhoneFixtures.Load("nip44/bech32.json");
        foreach (var row in document.RootElement.GetProperty("keys").EnumerateArray())
        {
            var secret = row.Bytes("secretKey");
            var pub = row.Bytes("publicKey");

            Assert.Equal(row.Text("nsec"), Nip19.EncodeNsec(secret));
            Assert.Equal(row.Text("npub"), Nip19.EncodeNpub(pub));
            Assert.Equal(secret, Nip19.DecodeNsec(row.Text("nsec")));
            Assert.Equal(pub, Nip19.DecodeNpub(row.Text("npub")));
        }
    }

    [Fact]
    public void Decode_UpperCase_Accepted()
    {
        using var document = PhoneFixtures.Load("nip44/bech32.json");
        var row = document.RootElement.GetProperty("keys")[0];

        Assert.Equal(row.Bytes("publicKey"), Nip19.DecodeNpub(row.Text("npub").ToUpperInvariant()));
    }

    [Fact]
    public void Decode_BadInput_Throws()
    {
        using var document = PhoneFixtures.Load("nip44/bech32.json");
        var row = document.RootElement.GetProperty("keys")[0];
        var npub = row.Text("npub");
        var corrupted = npub[..^1] + (npub[^1] == 'q' ? 'p' : 'q');
        var mixed = char.ToUpperInvariant(npub[0]) + npub[1..];

        foreach (var bad in new[] { corrupted, mixed, row.Text("nsec"), npub[..^2], "npub1", "" })
        {
            var error = Assert.Throws<NostrCryptoException>(() => Nip19.DecodeNpub(bad));
            Assert.Equal("invalid bech32", error.Message);
        }
    }

    [Fact]
    public void Encode_WrongLength_Throws() =>
        Assert.Throws<NostrCryptoException>(() => Nip19.EncodeNpub(new byte[31]));
}
