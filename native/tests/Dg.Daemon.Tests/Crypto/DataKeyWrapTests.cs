using Dg.Core.Json;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class DataKeyWrapTests
{
    private static readonly JsValue Fixture = FixtureJson.Load("crypto", "key-wrap.json");

    public static TheoryData<string> WrappedNames => new(Fixture.List("wrapped").Select(row => row.Text("name")));

    public static TheoryData<int> ShortLengths => new(Fixture.List("shortBlobs").Select(row => (int)row.Long("length")));

    [Theory]
    [MemberData(nameof(WrappedNames))]
    public void Wrap_BunVectorNonce_GivesTheVectorBlobWithNonceTagCiphertextLayout(string name)
    {
        var row = Fixture.List("wrapped").Single(candidate => candidate.Text("name") == name);

        var blob = DataKeyWrap.Wrap(row.Bytes("kek"), row.Bytes("dataKey"), row.Bytes("nonce"));

        Assert.Equal(row.Bytes("blob"), blob);
        Assert.Equal(row.Bytes("nonce"), blob[..12]);
        Assert.Equal(12 + 16 + row.Bytes("dataKey").Length, blob.Length);
    }

    [Theory]
    [MemberData(nameof(WrappedNames))]
    public void Unwrap_BunVectorBlob_ReturnsTheDataKey(string name)
    {
        var row = Fixture.List("wrapped").Single(candidate => candidate.Text("name") == name);

        Assert.Equal(row.Bytes("dataKey"), DataKeyWrap.Unwrap(row.Bytes("kek"), row.Bytes("blob")));
    }

    [Theory]
    [MemberData(nameof(WrappedNames))]
    public void Of_BunVectorKek_GivesTheBunFingerprint(string name)
    {
        var row = Fixture.List("wrapped").Single(candidate => candidate.Text("name") == name);

        Assert.Equal(row.Text("keyId"), KeyFingerprint.Of(row.Bytes("kek")));
    }

    [Fact]
    public void Unwrap_WrongKek_ThrowsTheBunText()
    {
        var row = Fixture.At("wrongKek");

        var thrown = Assert.Throws<EnvelopeException>(() => DataKeyWrap.Unwrap(row.Bytes("kek"), row.Bytes("blob")));

        Assert.Equal(row.Text("error"), thrown.Message);
    }

    [Theory]
    [MemberData(nameof(ShortLengths))]
    public void Unwrap_BlobShorterThanNonceAndTag_ThrowsTheBunText(int length)
    {
        var row = Fixture.List("shortBlobs").Single(candidate => candidate.Long("length") == length);

        var thrown = Assert.Throws<EnvelopeException>(() => DataKeyWrap.Unwrap(row.Bytes("kek"), row.Bytes("blob")));

        Assert.Equal(row.Text("error"), thrown.Message);
    }

    [Fact]
    public void Of_SameKekTwice_IsDeterministicAndDiffersForAnotherKek()
    {
        var first = new byte[32];
        var second = new byte[32];
        second[0] = 1;

        Assert.Equal(KeyFingerprint.Of(first), KeyFingerprint.Of(first));
        Assert.NotEqual(KeyFingerprint.Of(first), KeyFingerprint.Of(second));
        Assert.Equal(32, KeyFingerprint.Of(first).Length);
    }
}
