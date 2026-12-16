using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class SanitizeTests
{
    public static TheoryData<string> Rows => JobFixtures.Names("sanitize", "text");

    [Theory]
    [MemberData(nameof(Rows))]
    public void Apply_FixtureRow_GivesTheBunText(string rowName)
    {
        var row = JobFixtures.Row("sanitize", rowName);

        Assert.Equal(row.Text("expect"), Sanitize.Apply(row.Text("input")));
    }

    [Theory]
    [InlineData("a\u0000b", "a\\u{0}b")]
    [InlineData("\u007f", "\\u{7f}")]
    [InlineData("\u2028\u200b\ufeff", "\\u{2028}\\u{200b}\\u{feff}")]
    [InlineData("\ud83d\ude00", "\ud83d\ude00")]
    [InlineData("ok", "ok")]
    public void Apply_UnsafeCodePoints_AreEscapedAsLowercaseHex(string input, string expected)
    {
        Assert.Equal(expected, Sanitize.Apply(input));
    }

    [Fact]
    public void Apply_TagCharacterE0041_IsEscaped()
    {
        Assert.Equal("\\u{e0041}", Sanitize.Apply(char.ConvertFromUtf32(0xE0041)));
        Assert.Equal("\\u{e007f}", Sanitize.Apply(char.ConvertFromUtf32(0xE007F)));
        Assert.Equal(char.ConvertFromUtf32(0xE0080), Sanitize.Apply(char.ConvertFromUtf32(0xE0080)));
    }

    [Fact]
    public void Apply_LoneSurrogate_IsKept()
    {
        Assert.Equal("\ud800x", Sanitize.Apply("\ud800x"));
        Assert.Equal("x\udc00", Sanitize.Apply("x\udc00"));
    }
}
