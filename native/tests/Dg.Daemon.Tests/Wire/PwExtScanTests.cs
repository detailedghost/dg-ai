using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PwExtScanTests
{
    private static string Repeat(char c, int count) => new(c, count);

    [Theory]
    [InlineData("X-Api-Key", true)]
    [InlineData("", false)]
    [InlineData("a b", false)]
    [InlineData("a\n", false)]
    [InlineData("é", false)]
    [InlineData("x:y", false)]
    [InlineData("a`b|c~d", true)]
    [InlineData("K", false)]
    public void IsHeaderToken_Text_GivesTheVerdictOfTheBunPattern(string text, bool expected)
    {
        Assert.Equal(expected, PwExtScan.IsHeaderToken(text));
    }

    [Fact]
    public void IsHeaderToken_LengthBoundary_AcceptsOneTwentyEightAndRefusesOneTwentyNine()
    {
        Assert.True(PwExtScan.IsHeaderToken(Repeat('a', 128)));
        Assert.False(PwExtScan.IsHeaderToken(Repeat('a', 129)));
    }

    [Theory]
    [InlineData("a.b", true)]
    [InlineData("a", true)]
    [InlineData("", false)]
    [InlineData("a.", false)]
    [InlineData("a..b", false)]
    [InlineData(".a", false)]
    [InlineData("a.b\n", false)]
    [InlineData("a-b.c$d_e", true)]
    [InlineData("a b", false)]
    [InlineData("é", false)]
    public void IsJsonPath_Text_GivesTheVerdictOfTheBunPattern(string text, bool expected)
    {
        Assert.Equal(expected, PwExtScan.IsJsonPath(text));
    }

    [Theory]
    [InlineData("123e4567-e89b-12d3-a456-426614174000", true)]
    [InlineData("123E4567-e89b-12d3-a456-426614174000", false)]
    [InlineData("123e4567-e89b-12d3-a456-42661417400", false)]
    [InlineData("123e4567-e89b-12d3-a456-426614174000\n", false)]
    [InlineData("123e4567e89b-12d3-a456-4266141740000", false)]
    public void IsAssetId_Text_GivesTheVerdictOfTheBunPattern(string text, bool expected)
    {
        Assert.Equal(expected, PwExtScan.IsAssetId(text));
    }

    [Theory]
    [InlineData("text/plain", true)]
    [InlineData("TEXT/PLAIN", true)]
    [InlineData("a/b", true)]
    [InlineData("/b", false)]
    [InlineData("a/", false)]
    [InlineData("a/b/c", false)]
    [InlineData("-a/b", false)]
    [InlineData("a/b\n", false)]
    [InlineData("a/K", false)]
    [InlineData("ſ/a", false)]
    [InlineData("application/vnd.api+json", true)]
    [InlineData("a/b c", false)]
    public void IsMime_Text_GivesTheVerdictOfTheBunPattern(string text, bool expected)
    {
        Assert.Equal(expected, PwExtScan.IsMime(text));
    }

    [Fact]
    public void IsMime_PartLength_AcceptsSixtyFourAndRefusesSixtyFive()
    {
        Assert.True(PwExtScan.IsMime($"{Repeat('a', 64)}/b"));
        Assert.False(PwExtScan.IsMime($"{Repeat('a', 65)}/b"));
        Assert.True(PwExtScan.IsMime($"a/{Repeat('b', 64)}"));
        Assert.False(PwExtScan.IsMime($"a/{Repeat('b', 65)}"));
    }

    [Theory]
    [InlineData("data:image/png;base64,AAAA", true)]
    [InlineData("data:image/png;base64,AAAA==", true)]
    [InlineData("data:image/png;base64,", false)]
    [InlineData("data:image/gif;base64,AA", false)]
    [InlineData("data:image/jpeg;base64,A=A", false)]
    [InlineData("data:image/jpeg;base64,AA\n", false)]
    [InlineData("data:image/jpeg;base64,=", false)]
    [InlineData("DATA:image/png;base64,AA", false)]
    public void IsImageDataUrl_Text_GivesTheVerdictOfTheBunPattern(string text, bool expected)
    {
        Assert.Equal(expected, PwExtScan.IsImageDataUrl(text));
    }
}
