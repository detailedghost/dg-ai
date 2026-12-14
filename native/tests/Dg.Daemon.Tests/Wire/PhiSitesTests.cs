using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Wire;

public sealed class PhiSitesTests
{
    private const string ArabicPunycode = "https://xn--mgbh0fb.xn--kgbechtv";
    private const string ArabicUnicode = "https://مثال.إختبار";

    [Fact]
    public void IsSiteKey_PunycodeFormOfAnArabicHost_IsASiteKey()
    {
        Assert.True(PhiSites.IsSiteKey(ArabicPunycode));
        Assert.True(PhiSites.IsSiteKey("http://xn--mgbh0fb:8080"));
    }

    [Fact]
    public void ParseKey_PunycodeFormOfAnArabicHost_GivesTheCanonicalOriginAndHostname()
    {
        var url = PhiSites.ParseKey(ArabicPunycode);

        Assert.NotNull(url);
        Assert.Equal(ArabicPunycode, url.Origin);
        Assert.Equal("xn--mgbh0fb.xn--kgbechtv", url.Hostname);
    }

    [Fact]
    public void IsSiteKey_UnicodeFormOfAnArabicHost_IsNotASiteKey()
    {
        Assert.False(PhiSites.IsSiteKey(ArabicUnicode));
        Assert.Null(PhiSites.ParseKey(ArabicUnicode));
    }

    [Theory]
    [InlineData("http://xn--k316146o")]
    [InlineData("http://xn--ib9b")]
    [InlineData("http://xn--en32g")]
    public void ParseKey_PunycodeLabelThatOverflows_IsNotASiteKeyAndDoesNotThrow(string key)
    {
        var exception = Record.Exception(() => PhiSites.IsSiteKey(key));

        Assert.Null(exception);
        Assert.False(PhiSites.IsSiteKey(key));
        Assert.Null(PhiSites.ParseKey(key));
    }

    [Fact]
    public void IsSiteKey_PunycodeLabelThatDecodesToACompatibilityMappedLetter_IsNotASiteKeyLikeBun()
    {
        const string key = "http://xn--hba.com";
        var row = PwExtFixtures.Row("pw-ext", "pw-ext/sites", "site-punycode-compat-mapped-letter");

        Assert.False(PhiSites.IsSiteKey(key));
        Assert.Null(PhiSites.ParseKey(key));
        Assert.Equal(key, row.Parsed()!.AsString());
        Assert.False(row.Valid);
        Assert.Equal(row.Valid, PhiSites.IsSiteKey(key));
    }
}
