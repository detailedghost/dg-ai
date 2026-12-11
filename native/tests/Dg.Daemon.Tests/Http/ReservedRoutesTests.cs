using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Http;

public sealed class ReservedRoutesTests
{
    private static void AssertPlainNotFound(DaemonResponse answer)
    {
        Assert.Equal(404, answer.Status);
        Assert.Equal("not found", Heads.Text(answer));
        Assert.False(answer.NoSniff);
        Assert.Empty(answer.Headers);
    }

    [Theory]
    [InlineData("GET", "/secret-intake")]
    [InlineData("POST", "/secret-intake")]
    [InlineData("GET", "/ws")]
    [InlineData("GET", "/cli")]
    [InlineData("POST", "/assets")]
    [InlineData("GET", "/assets/abc")]
    [InlineData("DELETE", "/assets/abc")]
    [InlineData("GET", "/overwatch")]
    [InlineData("POST", "/overwatch/action")]
    [InlineData("POST", "/service-api/credentials")]
    [InlineData("GET", "/jobs")]
    [InlineData("POST", "/jobs/nightly/start")]
    [InlineData("GET", "/jobs/nightly/credentials")]
    public void ReservedPath_OfALaterSlice_Answers404NotFoundWithNoHardeningHeaders(string method, string path)
    {
        var rig = new SessionRig();

        AssertPlainNotFound(rig.Request(method, path, owner: true));
    }

    [Theory]
    [InlineData("POST", "/pair")]
    [InlineData("POST", "/pair/offer")]
    [InlineData("POST", "/pair/claim")]
    [InlineData("GET", "/pair")]
    public void Pair_AnyMethod_Answers404NotFound(string method, string path)
    {
        var rig = new SessionRig();

        AssertPlainNotFound(rig.Request(method, path, "{}", SessionRig.JsonHeaders, owner: true));
    }

    [Theory]
    [InlineData("GET", "/nope")]
    [InlineData("DELETE", "/start")]
    [InlineData("GET", "/start")]
    [InlineData("POST", "/status")]
    [InlineData("GET", "/chat/code")]
    [InlineData("GET", "/attach")]
    [InlineData("GET", "/sessions/clear")]
    [InlineData("POST", "/sessions/local")]
    public void UnknownPathOrMethod_Answers404NotFoundWithNoHardeningHeaders(string method, string path)
    {
        var rig = new SessionRig();

        AssertPlainNotFound(rig.Request(method, path, owner: true));
    }

    [Fact]
    public void ReservedPath_WithAForeignHost_IsRefusedByTheHostGuardBeforeAnything()
    {
        var rig = new SessionRig();

        var answer = rig.Request("GET", "/ws", host: "evil.example:4100");

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: Host header is not the loopback authority", Heads.Text(answer));
    }

    [Fact]
    public void Status_AfterSessionsExist_CountsTheActiveOnes()
    {
        var rig = new SessionRig();
        rig.StartSession();
        var second = rig.StartSession();
        rig.StartSession();
        rig.Send(new CloseSession(second.SessionId, CloseReason.Cli));

        var body = SessionRig.Parse(rig.Request("GET", "/status"));

        Assert.Equal(2, body.GetProperty("sessionCount").GetInt32());
    }
}
