using System.Text;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Sockets;

public sealed record SocketOpened(long SocketId, SocketKind Kind, string? Origin, bool LocalPage) : IDaemonMessage
{
    public Capability? Capability { get; init; }
}

public sealed record SocketFrameReceived(long SocketId, ReadOnlyMemory<byte> Payload, int? WireBytes = null) : IDaemonMessage
{
    public int WireLength => WireBytes ?? Payload.Length;

    private bool PrintMembers(StringBuilder builder)
    {
        builder.Append("SocketId = ").Append(SocketId).Append(", Bytes = ").Append(Payload.Length);
        return true;
    }
}

public sealed record SocketClosed(long SocketId) : IDaemonMessage;

public sealed record HandshakeReceived(long SocketId, ConnectHandshake Handshake) : IDaemonMessage;

public sealed record TouchSettled : IDaemonMessage;

public sealed record AfterTouch(IDaemonEffect Effect) : IGuardedEffect
{
    public IDaemonMessage? Message => null;

    public bool Holds(DaemonState state) => state.Sockets.Touch is not { Failed: true };
}
