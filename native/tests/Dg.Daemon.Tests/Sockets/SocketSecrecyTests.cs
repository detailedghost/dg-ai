using Dg.Core.Credentials;
using Dg.Daemon.Tests.Rig;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Sockets;

public sealed class SocketSecrecyTests
{
    private const string Token = "capability-token-that-must-never-print-0001";

    [Fact]
    public void BoundSession_ToString_HoldsNoStartCapability()
    {
        var bound = new BoundSession("session-1", new Secret(Token), "otter", "/work", "agent");

        Assert.DoesNotContain(Token, bound.ToString(), StringComparison.Ordinal);
        Assert.Equal(Token, bound.Token.Reveal());
    }

    [Fact]
    public void ConnectionRecord_ToString_HoldsNoCapabilityToken()
    {
        var record = new ConnectionRecord
        {
            SocketId = 3,
            Kind = SocketKind.Ws,
            Origin = "moz-extension://abc-123",
            Capabilities = [new Capability("session-1", new Secret(Token))],
        };

        Assert.DoesNotContain(Token, record.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void HandshakeMessage_ToString_HoldsNoCapabilityToken()
    {
        var handshake = new ConnectHandshake("session-1", new Secret(Token), 1, "1.0", ["snapshot"]);
        var message = new HandshakeReceived(3, handshake);

        Assert.DoesNotContain(Token, message.ToString(), StringComparison.Ordinal);
        Assert.DoesNotContain(Token, handshake.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void SocketsState_AfterAHandshake_HoldsNoCapabilityTokenInItsToString()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var id = rig.Open();
        rig.Connect(id, session);

        var text = rig.State.Sockets.ToString();

        Assert.True(rig.State.Sockets.Get(id)!.HasCapability(session.SessionId));
        Assert.DoesNotContain(session.Token.Reveal(), text, StringComparison.Ordinal);
        Assert.DoesNotContain(session.Token.Reveal(), rig.State.Sockets.Get(id)!.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void SendFrame_ToString_PrintsNoPayloadBytes()
    {
        var effect = new SendFrame(1, System.Text.Encoding.UTF8.GetBytes(Token));

        Assert.DoesNotContain(Token, effect.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void SocketFrameReceived_ToString_PrintsNoPayloadBytes()
    {
        var message = new SocketFrameReceived(1, System.Text.Encoding.UTF8.GetBytes($"{{\"token\":\"{Token}\"}}"));

        Assert.DoesNotContain(Token, message.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void WsAnswer_ToString_PrintsNoResponseBody()
    {
        var answer = new WsAnswer(200, $"{{\"token\":\"{Token}\"}}", false);

        Assert.DoesNotContain(Token, answer.ToString(), StringComparison.Ordinal);
        Assert.Contains(Token, answer.Text, StringComparison.Ordinal);
    }
}
