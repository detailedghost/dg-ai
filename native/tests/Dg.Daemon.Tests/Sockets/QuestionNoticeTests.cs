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
    public void UserMessage_SentAgainAfterTheNextQuestion_KeepsTheNoticeOfThatQuestion()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);
        rig.Sockets.Raw(page, """{"type":"page-hidden"}""");
        var reply = SocketRig.Chat("user-message", session, new JsonObject { ["messageId"] = "m-1", ["body"] = "yes" });
        Assert.True(Claim(rig, cli));
        rig.Sockets.Frame(page, reply);
        Assert.True(Claim(rig, cli));

        rig.Sockets.Frame(page, reply);

        Assert.False(Claim(rig, cli));
    }

    [Theory]
    [InlineData(true, false)]
    [InlineData(false, true)]
    public void Close_OfTheCliThatClaimed_KeepsTheClaimOnlyWhenTheNoticeWasShown(bool shown, bool notifyAgain)
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        Claim(rig, cli);

        if (shown)
            rig.Send(cli, "cli-notice-shown", []);
        rig.Sockets.Close(cli);

        Assert.Equal(notifyAgain, Claim(rig, rig.Open(session)));
    }

    [Fact]
    public void Close_OfAnOldClaim_KeepsTheClaimOfTheNextQuestion()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var old = rig.Open(session);
        var next = rig.Open(session);
        Claim(rig, old);
        rig.Send(next, "cli-send", new JsonObject { ["body"] = "next" });
        Assert.True(Claim(rig, next));

        rig.Send(old, "cli-notice-shown", []);
        rig.Sockets.Close(old);

        Assert.False(Claim(rig, next));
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
