using System.Text;

namespace Dg.Daemon.Tests.Http;

public sealed class TokenEqualityTests
{
    private const string Token = "k3Y-aB_9zQ0123456789abcdefghijklmnopqrstuv";

    [Fact]
    public void Equal_SameText_IsTrue()
    {
        Assert.True(TokenEquality.Equal(Token, new string(Token)));
    }

    [Fact]
    public void Equal_TwoEmptyTexts_IsTrue()
    {
        Assert.True(TokenEquality.Equal("", ""));
    }

    [Theory]
    [InlineData("")]
    [InlineData("k")]
    [InlineData("k3Y-aB_9zQ0123456789abcdefghijklmnopqrstuw")]
    [InlineData("K3Y-aB_9zQ0123456789abcdefghijklmnopqrstuv")]
    [InlineData("k3Y-aB_9zQ0123456789abcdefghijklmnopqrstuv=")]
    public void Equal_AnyOtherText_IsFalseInBothDirections(string other)
    {
        Assert.False(TokenEquality.Equal(Token, other));
        Assert.False(TokenEquality.Equal(other, Token));
    }

    [Theory]
    [InlineData("abc", "abc\0")]
    [InlineData("abc", "abc\0\0\0\0")]
    [InlineData("", "\0")]
    [InlineData("a\0", "a")]
    public void Equal_TextThatOnlyDiffersByTrailingNulPadding_IsFalse(string left, string right)
    {
        Assert.False(TokenEquality.Equal(left, right));
        Assert.False(TokenEquality.Equal(right, left));
    }

    [Fact]
    public void Equal_NonAsciiText_ComparesTheUtf8Bytes()
    {
        Assert.True(TokenEquality.Equal("töken-😀", "töken-😀"));
        Assert.False(TokenEquality.Equal("töken", "téken"));
        Assert.False(TokenEquality.Equal("é", "ee"));
        Assert.Equal(Encoding.UTF8.GetByteCount("é"), Encoding.UTF8.GetByteCount("ee"));
    }

    [Fact]
    public void Equal_VeryLongTexts_DoNotThrowAndOnlyTheLastCharacterDecides()
    {
        var left = new string('a', 1_000_000) + "x";
        var right = new string('a', 1_000_000) + "y";

        Assert.True(TokenEquality.Equal(left, new string(left)));
        Assert.False(TokenEquality.Equal(left, right));
        Assert.False(TokenEquality.Equal(left, left[..^1]));
    }
}
