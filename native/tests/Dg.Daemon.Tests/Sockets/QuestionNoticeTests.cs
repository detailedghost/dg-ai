using System.Text.Json.Nodes;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Sockets;

public sealed class QuestionNoticeTests
{
    private static bool Claim(CliRig rig, long cli)
    {
        rig.Send(cli, "cli-notice-claim", []);
        var answer = rig.Sockets.Sent(cli).Last();
        Assert.Equal("cli-notice-claim-result", answer.GetProperty("type").GetString());
        return answer.GetProperty("notify").GetBoolean();
    }

    [Fact]
    public void Claim_NoChatPage_NotifiesOnceForTheQuestion()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        Assert.True(Claim(rig, cli));
        Assert.False(Claim(rig, cli));
    }

    [Fact]
    public void Claim_ChatPage_NotifiesOnlyWhileThePageIsHidden()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);

        Assert.False(Claim(rig, cli));
        rig.Sockets.Raw(page, """{"type":"page-hidden"}""");
        rig.Sockets.Raw(page, """{"type":"page-visible"}""");
        Assert.False(Claim(rig, cli));
        rig.Sockets.Raw(page, """{"type":"page-hidden"}""");

        Assert.True(Claim(rig, cli));
        Assert.Equal(0, rig.Rig.State.Sockets.Get(page)!.InvalidFrames);
    }

    [Fact]
    public void Claim_OnlyTheExtensionHoldsTheSession_Notifies()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        rig.Sockets.OpenExtension(session);

        Assert.True(Claim(rig, rig.Open(session)));
    }

    [Theory]
    [InlineData(null, true)]
    [InlineData("reviewer", false)]
    public void Claim_AfterASend_NotifiesAgainOnlyWhenTheHumanGotTheMessage(string? to, bool notify)
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        Claim(rig, cli);

        rig.Send(cli, "cli-send", new JsonObject { ["body"] = "next", ["to"] = to });

        Assert.Equal(notify, Claim(rig, cli));
    }

    [Fact]
    public void Release_AfterANoticeThatDidNotShow_LetsTheQuestionClaimAgain()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());
        Claim(rig, cli);

        rig.Send(cli, "cli-notice-release", []);

        Assert.True(Claim(rig, cli));
    }

    [Fact]
    public void Close_OfTheSession_DropsItsQuestion()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        Claim(rig, rig.Open(session));

        rig.Rig.Send(new CloseSession(session.SessionId, CloseReason.Cli));

        Assert.Empty(rig.Rig.State.Sockets.Noticed);
    }
}
