using System.Text;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class CliSendTests
{
    private static JsonObject Send(string body, string? to = null) =>
        new() { ["body"] = body, ["to"] = to };

    private static string Recipient(CliRig rig) =>
        (string)RawDbText(rig, "SELECT recipient_identity FROM agent_messages");

    private static object RawDbText(CliRig rig, string sql)
    {
        using var raw = RawDb.Open(rig.Store.Home.DbPath);
        return RawDb.Scalar(raw, sql) ?? "";
    }

    [Fact]
    public void Send_WithoutTo_StoresAnAgentRowAndTellsEveryPageOfTheSession()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);

        rig.Send(cli, "cli-send", Send("done with the task"));

        var frame = rig.Sockets.Sent(page).Last(item => item.GetProperty("type").GetString() == "agent-message");
        Assert.Equal("done with the task", frame.GetProperty("body").GetString());
        Assert.Equal(session.SessionId, frame.GetProperty("sessionId").GetString());
        var stored = rig.Store.PeekAll(session.SessionId).Single();
        Assert.Equal("agent", stored.Role);
        Assert.Equal("done with the task", stored.Body);
        Assert.True(SessionRig.IsUuid(stored.Id));
        Assert.Empty(rig.Sockets.Sent(cli));
    }

    [Fact]
    public void Send_BodyOverTheUtf8Cap_GetsTheBunErrorAndStoresNothing()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var body = new string('é', (ChatFormat.MaxMessageBodyBytes / 2) + 1);
        var bytes = Encoding.UTF8.GetByteCount(body);

        rig.Send(cli, "cli-send", Send(body));

        var error = rig.Sockets.Sent(cli).Last();
        Assert.Equal("error", error.GetProperty("type").GetString());
        Assert.Equal(session.SessionId, error.GetProperty("sessionId").GetString());
        Assert.Equal(
            $"cli-send body of {bytes} bytes exceeds CHAT_MAX_MESSAGE_BODY_BYTES ({ChatFormat.MaxMessageBodyBytes})",
            error.GetProperty("message").GetString()
        );
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM messages"));
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM agent_messages"));
    }

    [Fact]
    public void Send_BodyOfExactlyTheCapInBytes_IsStored()
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);

        rig.Send(cli, "cli-send", Send(new string('é', ChatFormat.MaxMessageBodyBytes / 2)));

        Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM messages WHERE role = 'agent'"));
    }

    [Fact]
    public void Send_ToIsTrimmedBeforeItIsStored()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Send(cli, "cli-send", Send("hi", "  reviewer \t"));

        Assert.Equal("reviewer", Recipient(rig));
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM messages WHERE role = 'agent'"));
    }

    [Theory]
    [InlineData("")]
    [InlineData("   ")]
    public void Send_BlankTo_IsAnInvalidFrame(string to)
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Send(cli, "cli-send", Send("hi", to));

        Assert.Equal("error", rig.Sockets.SentTypes(cli).Last());
        Assert.Equal(1, rig.Rig.State.Sockets.Get(cli)!.InvalidFrames);
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM agent_messages"));
    }

    [Fact]
    public void Send_ToFromACapabilityWithNoLiveSession_GetsTheBunErrorAndStoresNothing()
    {
        using var rig = new CliRig();
        var cli = rig.Sockets.OpenCli(new Capability("ghost-session", new("ghost-token")));

        rig.Send(cli, "cli-send", Send("hello", "reviewer"));

        var error = rig.Sockets.Sent(cli).Last();
        Assert.Equal("cli-send to an agent identity requires a live session", error.GetProperty("message").GetString());
        Assert.Equal("ghost-session", error.GetProperty("sessionId").GetString());
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM agent_messages"));
    }

    [Fact]
    public void Send_ToAnIdentity_ReachesOneRecvOfThatIdentityAndNoPage()
    {
        using var rig = new CliRig();
        var sender = rig.Start("alpha");
        var receiver = rig.Start("beta");
        var senderCli = rig.Open(sender);
        var receiverCli = rig.Open(receiver);
        var page = rig.Sockets.OpenPage(sender);
        rig.Recv(receiverCli, block: true, timeoutMs: 20_000);

        rig.Send(senderCli, "cli-send", Send("ping", "beta"));

        Assert.Equal(["delivered"], rig.Outcomes(receiverCli));
        var message = rig.Results(receiverCli)[0].GetProperty("message");
        Assert.Equal("ping", message.GetProperty("body").GetString());
        Assert.Equal("alpha", message.GetProperty("from").GetString());
        Assert.Equal("beta", message.GetProperty("to").GetString());
        Assert.Equal("agent", message.GetProperty("role").GetString());
        Assert.DoesNotContain(rig.Sockets.SentTypes(page), type => type == "agent-message");
    }

    [Fact]
    public void Send_ToAnIdentityWithTwoLiveSessions_IsClaimedByExactlyOneParkedRecv()
    {
        using var rig = new CliRig();
        var sender = rig.Open(rig.Start("alpha"));
        var first = rig.Open(rig.Start("beta", "/work/one"));
        var second = rig.Open(rig.Start("beta", "/work/two"));
        rig.Recv(first, block: true, timeoutMs: 20_000);
        rig.Recv(second, block: true, timeoutMs: 20_000);

        rig.Send(sender, "cli-send", Send("only one of you", "beta"));

        Assert.Equal(1, rig.Outcomes(first).Count(outcome => outcome == "delivered") + rig.Outcomes(second).Count(outcome => outcome == "delivered"));
        Assert.Equal(2, rig.Timers.Count);
    }

    [Fact]
    public void Send_ToAnIdentityWithNoLiveSession_WaitsForALaterAttach()
    {
        using var rig = new CliRig();
        var sender = rig.Open(rig.Start("alpha"));
        rig.Send(sender, "cli-send", Send("for later", "gamma"));
        Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM agent_messages WHERE delivered_at IS NULL AND claim_id IS NULL"));

        var late = rig.Open(rig.Start("gamma"));
        rig.Recv(late, block: false);

        var result = Assert.Single(rig.Results(late));
        Assert.Equal("delivered", result.GetProperty("outcome").GetString());
        Assert.Equal("for later", result.GetProperty("message").GetProperty("body").GetString());
    }

    [Fact]
    public void Recv_SenderOfAnAgentMessage_DoesNotClaimItsOwnMessage()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start("alpha"));
        rig.Send(cli, "cli-send", Send("to my own identity", "alpha"));

        rig.Recv(cli, block: false);

        Assert.Equal(["empty"], rig.Outcomes(cli));
    }

    [Fact]
    public void Recv_HumanAndAgentMessagesWaiting_DeliversTheHumanOneFirst()
    {
        using var rig = new CliRig();
        var sender = rig.Open(rig.Start("alpha"));
        var session = rig.Start("beta");
        var cli = rig.Open(session);
        rig.Send(sender, "cli-send", Send("from an agent", "beta"));
        rig.HumanSays(session, "from a human", "m-7");

        rig.Recv(cli, block: false);
        rig.Recv(cli, block: false);

        var roles = rig.Results(cli).Select(result => result.GetProperty("message").GetProperty("role").GetString()).ToList();
        Assert.Equal(["user", "agent"], roles);
    }

    [Fact]
    public void Ack_AgentMessageClaim_StopsItFromBeingDeliveredAgainAfterTheLease()
    {
        using var rig = new CliRig();
        var sender = rig.Open(rig.Start("alpha"));
        var cli = rig.Open(rig.Start("beta"));
        rig.Send(sender, "cli-send", Send("ack me", "beta"));
        rig.Recv(cli, block: false);
        var claimId = rig.Results(cli)[0].GetProperty("message").GetProperty("claimId").GetString();

        rig.Send(cli, "cli-ack", new JsonObject { ["claimId"] = claimId });
        rig.Advance(TimeSpan.FromMinutes(5));
        rig.Recv(cli, block: false);

        Assert.Equal(["delivered", "empty"], rig.Outcomes(cli));
        Assert.Equal(1, rig.Count("SELECT COUNT(*) FROM agent_messages WHERE delivered_at IS NOT NULL"));
    }

    [Theory]
    [InlineData("running")]
    [InlineData("awaiting-input")]
    public void Progress_ValidState_StoresAStatusEventAndTellsThePages(string state)
    {
        using var rig = new CliRig();
        var session = rig.Start();
        var cli = rig.Open(session);
        var page = rig.Sockets.OpenPage(session);

        rig.Send(cli, "cli-progress", new JsonObject { ["state"] = state });

        var frame = rig.Sockets.Sent(page).Last(item => item.GetProperty("type").GetString() == "progress");
        Assert.Equal(state, frame.GetProperty("state").GetString());
        Assert.Equal(session.SessionId, frame.GetProperty("sessionId").GetString());
        Assert.Equal(state, rig.Store.PeekStatusEvents(session.SessionId).Last().State);
    }

    [Fact]
    public void Progress_UnknownState_IsAnInvalidFrameAndStoresNothing()
    {
        using var rig = new CliRig();
        var cli = rig.Open(rig.Start());

        rig.Send(cli, "cli-progress", new JsonObject { ["state"] = "napping" });

        Assert.Equal("error", rig.Sockets.SentTypes(cli).Last());
        Assert.Equal(1, rig.Rig.State.Sockets.Get(cli)!.InvalidFrames);
        Assert.Equal(0, rig.Count("SELECT COUNT(*) FROM status_events"));
    }
}
