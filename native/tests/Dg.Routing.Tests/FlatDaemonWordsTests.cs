namespace Dg.Routing.Tests;

public sealed class FlatDaemonWordsTests
{
    [Theory]
    [InlineData("job")]
    [InlineData("autostart")]
    public void Flat_JobAndAutostart_RouteToTheDaemonProgramUnderTheirOwnName(string word)
    {
        var target = RouteTable.Flat[word];

        Assert.Equal("dg-daemon", target.Program);
        Assert.Equal([word], target.Command);
    }

    [Fact]
    public void Flat_DaemonGroupWordsOtherThanJobAndAutostart_StayUnderTheirGroup()
    {
        foreach (var word in new[] { "serve", "status", "stop", "restart", "origin", "sessions", "completion" })
            Assert.DoesNotContain(word, RouteTable.Flat.Keys);
    }
}
