using Dg.Phone.Listener;

namespace Dg.Phone.Tests.Listener;

public sealed class NodeDebugTests
{
    [Theory]
    [InlineData("dg-phone", true)]
    [InlineData("DG-PHONE", true)]
    [InlineData("http,dg-phone", true)]
    [InlineData("http, dg-phone", false)]
    [InlineData("*phone", true)]
    [InlineData("d*-p*e", true)]
    [InlineData("*", true)]
    [InlineData("dg-*", true)]
    [InlineData("dg-phone-x", false)]
    [InlineData("http", false)]
    [InlineData("", false)]
    [InlineData(null, false)]
    public void Enabled_NodeDebugValue_MatchesLikeNodeDebuglog(string? value, bool expected)
    {
        Assert.Equal(expected, NodeDebug.Enabled(value, "dg-phone"));
    }

    [Fact]
    public void Line_Message_CarriesTheSectionAndPid()
    {
        Assert.Equal("DG-PHONE 77: hello", NodeDebug.Line("dg-phone", 77, "hello"));
    }
}
