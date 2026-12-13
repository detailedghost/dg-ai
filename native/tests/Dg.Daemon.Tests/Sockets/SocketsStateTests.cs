using Dg.Daemon.Sessions;
using System.Runtime.InteropServices;
using System.Text;
using Dg.Core.Credentials;

namespace Dg.Daemon.Tests.Sockets;

public sealed class SocketsStateTests
{
    private static ReadOnlyMemory<byte> Payload(string text) => Encoding.UTF8.GetBytes(text);

    [Fact]
    public void SocketOpened_AddsARecordInOpenOrderAndOpenCountFollows()
    {
        using var rig = new SocketRig();

        var first = rig.Open(SocketKind.Ws, "moz-extension://abc-123");
        var second = rig.Open(SocketKind.Cli, null);

        Assert.Equal(2, rig.State.Sockets.OpenCount);
        Assert.Equal([first, second], rig.State.Sockets.Connections.Select(connection => connection.SocketId));
        var record = Assert.IsType<ConnectionRecord>(rig.State.Sockets.Get(first));
        Assert.Equal(SocketKind.Ws, record.Kind);
        Assert.Equal("moz-extension://abc-123", record.Origin);
        Assert.False(record.LocalPage);
        Assert.Empty(record.Capabilities);
        Assert.Equal(0, record.InvalidFrames);
    }

    [Fact]
    public void SocketClosed_RemovesTheRecordAndIgnoresAnUnknownSocket()
    {
        using var rig = new SocketRig();
        var id = rig.Open();

        rig.Close(id);
        rig.Close(id);
        rig.Close(999);

        Assert.Equal(0, rig.State.Sockets.OpenCount);
        Assert.Null(rig.State.Sockets.Get(id));
    }

    [Fact]
    public void OpenCount_FillsTheSocketCountOfIdleInputs()
    {
        using var rig = new SocketRig();
        rig.Open();
        rig.Open();

        Assert.Equal(2, IdleInputs.Of(rig.State).Sockets);
        Assert.False(IdleInputs.Of(rig.State).IsIdle);
    }

    [Fact]
    public void ForEachExtension_OnlyReachesExtensionSocketsThatMatchThePin()
    {
        using var rig = new SocketRig(pinned: "moz-extension://abc-123");
        var extension = rig.Open(origin: "moz-extension://abc-123");
        var stale = rig.Open(origin: "moz-extension://other");
        var page = rig.Open(origin: "http://127.0.0.1:4100", localPage: true);
        var cli = rig.Open(SocketKind.Cli, null);

        var effects = Fanout.ForEachExtension(rig.State.Sockets, "moz-extension://abc-123", Payload("x"));

        Assert.Equal([extension], effects.OfType<SendFrame>().Select(send => send.SocketId));
        Assert.DoesNotContain(stale, effects.OfType<SendFrame>().Select(send => send.SocketId));
        Assert.DoesNotContain(page, effects.OfType<SendFrame>().Select(send => send.SocketId));
        Assert.DoesNotContain(cli, effects.OfType<SendFrame>().Select(send => send.SocketId));
    }

    [Fact]
    public void ForEachExtension_WithNoPin_ReachesNoSocket()
    {
        using var rig = new SocketRig(pinned: null);
        var a = rig.Open(origin: "moz-extension://a");
        var b = rig.Open(origin: "moz-extension://b");

        var effects = Fanout.ForEachExtension(rig.State.Sockets, null, Payload("x"));

        Assert.Empty(effects);
        Assert.NotEqual(a, b);
    }

    [Fact]
    public void IsExtensionPeer_RejectsALocalPageAndACliSocketAndAPinMismatchAndAnAbsentPin()
    {
        var extension = new ConnectionRecord { SocketId = 1, Kind = SocketKind.Ws, Origin = "moz-extension://a" };

        Assert.True(Fanout.IsExtensionPeer(extension, "moz-extension://a"));
        Assert.False(Fanout.IsExtensionPeer(extension, null));
        Assert.False(Fanout.IsExtensionPeer(extension, "moz-extension://b"));
        Assert.False(Fanout.IsExtensionPeer(extension with { LocalPage = true }, null));
        Assert.False(Fanout.IsExtensionPeer(extension with { Kind = SocketKind.Cli }, null));
    }

    [Fact]
    public void BroadcastToPages_SkipsCliSocketsAndSocketsWithNoCapability()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        var capable = rig.OpenPage(session);
        var bare = rig.Open(origin: "http://127.0.0.1:4100", localPage: true);
        var cli = rig.Open(SocketKind.Cli, null);
        rig.Connect(cli, session);

        var effects = Fanout.BroadcastToPages(rig.State.Sockets, session.SessionId, Payload("x"));

        Assert.Equal([capable], effects.OfType<SendFrame>().Select(send => send.SocketId));
        Assert.DoesNotContain(bare, effects.OfType<SendFrame>().Select(send => send.SocketId));
    }

    [Fact]
    public void ForEachCapableOf_ReachesOnlyTheSocketsHoldingThatSessionInOpenOrder()
    {
        using var rig = new SocketRig();
        var a = rig.Rig.StartSession();
        var b = rig.Rig.StartSession();
        var first = rig.OpenPage(a);
        var other = rig.OpenPage(b);
        var second = rig.OpenExtension(a);

        var effects = Fanout.ForEachCapableOf(rig.State.Sockets, a.SessionId, Payload("x"));

        Assert.Equal([first, second], effects.OfType<SendFrame>().Select(send => send.SocketId));
        Assert.DoesNotContain(other, effects.OfType<SendFrame>().Select(send => send.SocketId));
    }

    [Fact]
    public void FanOut_BuildsOnePayloadAndEverySendFrameSharesIt()
    {
        using var rig = new SocketRig();
        var session = rig.Rig.StartSession();
        rig.OpenPage(session);
        rig.OpenPage(session);
        rig.OpenExtension(session);
        var payload = Payload("{\"type\":\"x\"}");

        var sends = Fanout.ForEachCapableOf(rig.State.Sockets, session.SessionId, payload).OfType<SendFrame>().ToList();

        Assert.Equal(3, sends.Count);
        foreach (var send in sends)
        {
            Assert.True(MemoryMarshal.TryGetArray(send.Payload, out var segment));
            Assert.True(MemoryMarshal.TryGetArray(payload, out var original));
            Assert.Same(original.Array, segment.Array);
            Assert.Equal(original.Offset, segment.Offset);
        }
    }

    [Fact]
    public void State_HoldsNoPinnedOriginAndNoHostHandle()
    {
        var members = typeof(SocketsState).GetProperties().Select(property => property.Name).Concat(typeof(ConnectionRecord).GetProperties().Select(property => property.Name)).ToList();

        Assert.DoesNotContain(members, name => name.Contains("Pinned", StringComparison.Ordinal));
        Assert.DoesNotContain(members, name => name.Contains("Socket", StringComparison.Ordinal) && name != "SocketId");
        Assert.DoesNotContain(typeof(ConnectionRecord).GetProperties(), property => property.PropertyType == typeof(IDaemonSocket));
    }
}
