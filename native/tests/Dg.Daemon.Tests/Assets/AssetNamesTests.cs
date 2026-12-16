using Dg.Daemon.Assets;

namespace Dg.Daemon.Tests.Assets;

public sealed class AssetNamesTests
{
    [Fact]
    public void ContentTypeOf_Svg_IsKnownButAttachmentOnly()
    {
        Assert.Equal(new AssetContentType("image/svg+xml", false), AssetNames.ContentTypeOf("logo.SVG"));
    }

    [Fact]
    public void ContentTypeOf_Html_IsKnownButAttachmentOnly()
    {
        Assert.Equal(new AssetContentType("text/html", false), AssetNames.ContentTypeOf("page.html"));
        Assert.Equal(new AssetContentType("text/html", false), AssetNames.ContentTypeOf("page.htm"));
    }

    [Theory]
    [InlineData("archive.tar.gz")]
    [InlineData("script.js")]
    [InlineData("trailing.")]
    public void ContentTypeOf_UnknownExtension_FallsBackToTheGenericDownloadType(string filename)
    {
        Assert.Equal(new AssetContentType("application/octet-stream", false), AssetNames.ContentTypeOf(filename));
    }

    [Theory]
    [InlineData("README")]
    [InlineData(".png")]
    [InlineData("..")]
    public void ContentTypeOf_NoExtension_FallsBackToTheGenericDownloadType(string filename)
    {
        Assert.Equal(new AssetContentType("application/octet-stream", false), AssetNames.ContentTypeOf(filename));
    }

    [Theory]
    [InlineData("a.png", "image/png")]
    [InlineData("a.JPG", "image/jpeg")]
    [InlineData("a.jpeg", "image/jpeg")]
    [InlineData("a.gif", "image/gif")]
    [InlineData("a.webp", "image/webp")]
    public void Disposition_OfASafeRasterType_IsABareInline(string filename, string contentType)
    {
        var type = AssetNames.ContentTypeOf(filename);

        Assert.Equal(contentType, type.ContentType);
        Assert.Equal("inline", AssetNames.Disposition(type, filename));
    }

    [Fact]
    public void Disposition_OfANonAsciiName_CarriesTheRfc5987ValueBesideAnAsciiFallback()
    {
        Assert.Equal(
            "attachment; filename=\"r_sum_ (1)*.pdf\"; filename*=UTF-8''r%C3%A9sum%C3%A9%20%281%29%2A.pdf",
            AssetNames.Disposition(AssetNames.ContentTypeOf("résumé (1)*.pdf"), "résumé (1)*.pdf")
        );
    }

    [Fact]
    public void Disposition_OfAQuoteAndABackslash_ReplacesThemInTheQuotedNameAndEscapesThemInTheValue()
    {
        Assert.Equal(
            "attachment; filename=\"a_b_c.txt\"; filename*=UTF-8''a%22b%5Cc.txt",
            AssetNames.Disposition(AssetNames.ContentTypeOf("a\"b\\c.txt"), "a\"b\\c.txt")
        );
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void Disposition_OfABlankName_FallsBackToAsset(string filename)
    {
        Assert.StartsWith("attachment; filename=\"asset\";", AssetNames.Disposition(AssetNames.ContentTypeOf(filename), filename), StringComparison.Ordinal);
    }

    [Fact]
    public void IsFlatSegment_OfTheUuidThatRegisterWrites_IsTrue()
    {
        Assert.True(AssetNames.IsFlatSegment("9f2c1b40-6a7d-4e58-9b31-0c5d8e2a71f4"));
    }

    [Theory]
    [InlineData("")]
    [InlineData(".")]
    [InlineData("..")]
    [InlineData("../x")]
    [InlineData("a/b")]
    [InlineData("a\\b")]
    [InlineData("/etc/passwd")]
    [InlineData("nul\0byte")]
    public void IsFlatSegment_OfANonFlatName_IsFalse(string name)
    {
        Assert.False(AssetNames.IsFlatSegment(name));
    }

    [Theory]
    [InlineData("9f2c1b40-6a7d-4e58-9b31-0c5d8e2a71f4", true)]
    [InlineData("9F2C1B40-6A7D-4E58-9B31-0C5D8E2A71F4", true)]
    [InlineData("9f2c1b40-6a7d-4e58-9b31-0c5d8e2a71f", false)]
    [InlineData("9f2c1b40x6a7d-4e58-9b31-0c5d8e2a71f4", false)]
    [InlineData("definitely-not-a-uuid", false)]
    public void IsUuidShaped_MatchesTheCaseInsensitiveSessionPattern(string name, bool expected)
    {
        Assert.Equal(expected, AssetNames.IsUuidShaped(name));
    }
}
