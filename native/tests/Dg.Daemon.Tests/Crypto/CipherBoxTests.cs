using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Crypto;

namespace Dg.Daemon.Tests.Crypto;

public sealed class CipherBoxTests
{
    private static readonly JsValue Fixture = FixtureJson.Load("crypto", "envelope.json");

    private static readonly byte[] DataKey = Fixture.Bytes("dataKey");

    public static TheoryData<string> VectorNames =>
        new(Fixture.List("vectors").Select(vector => vector.Text("name")));

    public static TheoryData<string> FailureNames =>
        new(Fixture.List("failures").Select(failure => failure.Text("name")));

    public static TheoryData<int> NonceLengths =>
        new(Fixture.List("nonceLengths").Select(row => (int)row.Long("length")));

    private static JsValue Vector(string name) => Fixture.List("vectors").Single(vector => vector.Text("name") == name);

    private static byte[] AadOf(JsValue fields) =>
        Aad.Build(fields.Text("domain"), fields.Text("sessionId"), fields.Text("rowId"), (int)fields.Long("formatVersion"));

    [Theory]
    [MemberData(nameof(VectorNames))]
    public void Decrypt_BunVector_ReturnsThePlaintext(string name)
    {
        var vector = Vector(name);
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());

        var plaintext = box.Decrypt(vector.Bytes("ciphertext"), vector.Bytes("nonce"), vector.Bytes("tag"), AadOf(vector));

        Assert.Equal(vector.Bytes("plaintext"), plaintext);
    }

    [Theory]
    [MemberData(nameof(VectorNames))]
    public void EncryptBytes_BunVectorNonce_GivesTheVectorBytes(string name)
    {
        var vector = Vector(name);
        using var box = new CipherBox(DataKey, ScriptedRandom.Replay([vector.Bytes("nonce")], []));

        var envelope = box.EncryptBytes(vector.Bytes("plaintext"), AadOf(vector));

        Assert.Equal(vector.Bytes("ciphertext"), envelope.Ciphertext);
        Assert.Equal(vector.Bytes("nonce"), envelope.Nonce);
        Assert.Equal(vector.Bytes("tag"), envelope.Tag);
    }

    [Theory]
    [MemberData(nameof(VectorNames))]
    public void BuildAad_BunVector_GivesTheJsonBytesOfDSRV(string name)
    {
        var vector = Vector(name);

        Assert.Equal(vector.Text("aad"), Encoding.UTF8.GetString(AadOf(vector)));
    }

    [Theory]
    [MemberData(nameof(FailureNames))]
    public void Decrypt_WrongAadOrChangedTagBit_ThrowsTheBunText(string name)
    {
        var failure = Fixture.List("failures").Single(row => row.Text("name") == name);
        var vector = Vector(failure.Text("vector"));
        var aad = failure.Has("aad") ? AadOf(failure.At("aad")) : AadOf(vector);
        var tag = vector.Bytes("tag");
        if (failure.Text("kind") == "tagBit")
            tag[(int)failure.Long("byteIndex")] ^= (byte)failure.Long("mask");
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());

        var thrown = Assert.Throws<EnvelopeException>(() => box.Decrypt(vector.Bytes("ciphertext"), vector.Bytes("nonce"), tag, aad));

        Assert.Equal(failure.Text("error"), thrown.Message);
    }

    [Theory]
    [MemberData(nameof(NonceLengths))]
    public void Decrypt_NonceNotTwelveBytes_ThrowsTheBunText(int length)
    {
        var row = Fixture.List("nonceLengths").Single(candidate => candidate.Long("length") == length);
        var vector = Fixture.List("vectors")[0];
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());

        var thrown = Assert.Throws<EnvelopeException>(() =>
            box.Decrypt(vector.Bytes("ciphertext"), new byte[length], vector.Bytes("tag"), AadOf(vector)));

        Assert.Equal(row.Text("error"), thrown.Message);
    }

    [Fact]
    public void EncryptRecord_ThenDecrypt_RoundTripsThePlaintext()
    {
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());
        var aad = Aad.Build("message-body", "session-1", "row-1", 1);

        var envelope = box.EncryptRecord("hello agent - needle-ROUNDTRIP-42", aad);

        Assert.Equal(
            "hello agent - needle-ROUNDTRIP-42",
            Encoding.UTF8.GetString(box.Decrypt(envelope.Ciphertext, envelope.Nonce, envelope.Tag, aad))
        );
    }

    [Fact]
    public void EncryptRecord_TwoCalls_DrawTwoDifferentTwelveByteNonces()
    {
        var random = ScriptedRandom.Counting();
        using var box = new CipherBox(DataKey, random);
        var aad = Aad.Build("message-body", "session-1", "row-2", 1);

        var first = box.EncryptRecord("same body", aad);
        var second = box.EncryptRecord("same body", aad);

        Assert.Equal(12, first.Nonce.Length);
        Assert.Equal(new[] { 12, 12 }, random.FillSizes);
        Assert.NotEqual(first.Nonce, second.Nonce);
        Assert.NotEqual(first.Ciphertext, second.Ciphertext);
    }

    [Fact]
    public void Decrypt_CiphertextMovedToAnotherRowsAad_Throws()
    {
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());
        var envelope = box.EncryptRecord("secret body", Aad.Build("message-body", "session-1", "row-a", 1));

        Assert.Throws<EnvelopeException>(() =>
            box.Decrypt(envelope.Ciphertext, envelope.Nonce, envelope.Tag, Aad.Build("message-body", "session-1", "row-b", 1)));
    }

    [Fact]
    public void EncryptBytes_BinaryPlaintext_RoundTripsWithoutInflation()
    {
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());
        byte[] plaintext = [0x89, 0x50, 0x4e, 0x47, 0xff, 0xfe, 0x00, 0xc0, 0xaf, 1, 2, 3];
        var aad = Aad.Build("asset-bytes", "session-1", "row-bytes-1", 2);

        var envelope = box.EncryptBytes(plaintext, aad);

        Assert.Equal(plaintext.Length, envelope.Ciphertext.Length);
        Assert.Equal(plaintext, box.Decrypt(envelope.Ciphertext, envelope.Nonce, envelope.Tag, aad));
    }

    [Fact]
    public void BuildAad_ChangingAnyField_ChangesTheBytes()
    {
        var baseline = Aad.Build("message-body", "s1", "r1", 1);

        Assert.NotEqual(baseline, Aad.Build("command-argv", "s1", "r1", 1));
        Assert.NotEqual(baseline, Aad.Build("message-body", "s2", "r1", 1));
        Assert.NotEqual(baseline, Aad.Build("message-body", "s1", "r2", 1));
        Assert.NotEqual(baseline, Aad.Build("message-body", "s1", "r1", 2));
        Assert.Equal(baseline, Aad.Build("message-body", "s1", "r1", 1));
    }

    [Fact]
    public void Dispose_Box_RefusesFurtherEncryptAndDecrypt()
    {
        var box = new CipherBox(DataKey, ScriptedRandom.Counting());
        var envelope = box.EncryptRecord("kept", Aad.Build("message-body", "s", "r", 1));

        box.Dispose();

        Assert.Throws<ObjectDisposedException>(() => box.EncryptRecord("again", Aad.Build("message-body", "s", "r", 1)));
        Assert.Throws<ObjectDisposedException>(() => box.Decrypt(envelope.Ciphertext, envelope.Nonce, envelope.Tag, Aad.Build("message-body", "s", "r", 1)));
    }

    [Fact]
    public void Constructor_KeyThatIsNotThirtyTwoBytes_ThrowsInvalidKeyLength()
    {
        var thrown = Assert.Throws<EnvelopeException>(() => new CipherBox(new byte[16], ScriptedRandom.Counting()));

        Assert.Equal("Invalid key length", thrown.Message);
    }

    [Fact]
    public void Decrypt_TagThatIsNotSixteenBytes_ThrowsTheBunText()
    {
        using var box = new CipherBox(DataKey, ScriptedRandom.Counting());
        var aad = Aad.Build("message-body", "s", "r", 1);
        var envelope = box.EncryptRecord("x", aad);

        var thrown = Assert.Throws<EnvelopeException>(() => box.Decrypt(envelope.Ciphertext, envelope.Nonce, envelope.Tag.AsSpan(0, 15), aad));

        Assert.Equal("Invalid authentication tag length: 15", thrown.Message);
    }
}
