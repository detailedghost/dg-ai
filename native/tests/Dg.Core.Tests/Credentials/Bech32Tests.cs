using Dg.Core.Credentials;

namespace Dg.Core.Tests.Credentials;

public sealed class Bech32Tests
{
    private const string Hrp = "age-secret-key-pq-";

    private static readonly byte[] Payload = Enumerable.Range(0, 32).Select(i => (byte)(i * 7 + 3)).ToArray();

    private static string Line => Bech32.Encode32(Hrp, Payload);

    private static bool Decode(string hrp, string value, out byte[] output)
    {
        output = new byte[32];
        return Bech32.TryDecode32(hrp, value, output);
    }

    [Fact]
    public void TryDecode32_LowerCaseLine_GivesThePayload()
    {
        Assert.True(Decode(Hrp, Line, out var output));
        Assert.Equal(Payload, output);
    }

    [Fact]
    public void TryDecode32_UpperCaseLine_GivesThePayload()
    {
        Assert.True(Decode(Hrp, Line.ToUpperInvariant(), out var output));
        Assert.Equal(Payload, output);
    }

    [Fact]
    public void TryDecode32_MixedCase_IsRefused()
    {
        var mixed = char.ToUpperInvariant(Line[0]) + Line[1..];

        Assert.False(Decode(Hrp, mixed, out var output));
        Assert.All(output, value => Assert.Equal(0, value));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(25)]
    [InlineData(50)]
    [InlineData(75)]
    public void TryDecode32_ChangedCharacter_IsRefused(int index)
    {
        var line = Line.ToCharArray();
        line[index] = line[index] == 'q' ? 'p' : 'q';

        Assert.False(Decode(Hrp, new string(line), out var output));
        Assert.All(output, value => Assert.Equal(0, value));
    }

    [Fact]
    public void TryDecode32_WrongPrefix_IsRefused()
    {
        Assert.False(Decode("age-secret-key-", Line, out _));
        Assert.False(Decode("nsec", Line, out _));
        Assert.False(Decode(Hrp, Line.Replace("age-secret-key-pq-", "age-secret-key-xx-", StringComparison.Ordinal), out _));
    }

    [Fact]
    public void TryDecode32_WrongLength_IsRefused()
    {
        Assert.False(Decode(Hrp, Line[..^1], out _));
        Assert.False(Decode(Hrp, Line + "q", out _));
        Assert.False(Decode(Hrp, string.Empty, out _));
    }

    [Fact]
    public void TryDecode32_NonAsciiCharacter_IsRefused()
    {
        Assert.False(Decode(Hrp, Line[..^1] + "\u00e9", out _));
        Assert.False(Decode(Hrp, Line[..^1] + " ", out _));
    }

    [Fact]
    public void Encode32_Payload_RoundTripsAndIsLowerCase()
    {
        Assert.Equal(Line.ToLowerInvariant(), Line);
        Assert.StartsWith(Hrp + "1", Line, StringComparison.Ordinal);
        Assert.Equal(Hrp.Length + 1 + 58, Line.Length);
    }

    [Fact]
    public void Encode32_And_TryDecode32_WrongBufferSize_Throw()
    {
        Assert.Throws<ArgumentOutOfRangeException>(() => Bech32.Encode32(Hrp, new byte[31]));
        Assert.Throws<ArgumentOutOfRangeException>(() => Bech32.TryDecode32(Hrp, Line, new byte[33]));
    }
}
