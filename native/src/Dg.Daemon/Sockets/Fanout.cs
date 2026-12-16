using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Sockets;

public static class Fanout
{
    public static bool IsExtensionPeer(ConnectionRecord connection, string? pinnedOrigin)
    {
        ArgumentNullException.ThrowIfNull(connection);
        return connection.Kind == SocketKind.Ws
            && !connection.LocalPage
            && pinnedOrigin is not null
            && string.Equals(pinnedOrigin, connection.Origin, StringComparison.Ordinal);
    }

    public static IReadOnlyList<IDaemonEffect> BroadcastToPages(SocketsState sockets, string sessionId, ReadOnlyMemory<byte> payload)
    {
        ArgumentNullException.ThrowIfNull(sockets);
        List<IDaemonEffect> effects = [];
        foreach (var connection in sockets.Connections)
        {
            if (connection.Kind == SocketKind.Ws && connection.Capabilities.Count > 0)
                effects.Add(new SendFrame(connection.SocketId, payload));
        }
        return effects;
    }

    public static void ToPagesOf(SocketsState sockets, string sessionId, ReadOnlyMemory<byte> payload, List<IDaemonEffect> effects)
    {
        ArgumentNullException.ThrowIfNull(sockets);
        ArgumentNullException.ThrowIfNull(effects);
        foreach (var connection in sockets.Connections)
        {
            if (connection.Kind == SocketKind.Ws && connection.HasCapability(sessionId))
                effects.Add(new SendFrame(connection.SocketId, payload));
        }
    }

    public static IReadOnlyList<IDaemonEffect> ForEachCapableOf(SocketsState sockets, string sessionId, ReadOnlyMemory<byte> payload)
    {
        ArgumentNullException.ThrowIfNull(sockets);
        List<IDaemonEffect> effects = [];
        foreach (var connection in sockets.Connections)
        {
            if (connection.HasCapability(sessionId))
                effects.Add(new SendFrame(connection.SocketId, payload));
        }
        return effects;
    }

    public static IReadOnlyList<IDaemonEffect> ForEachExtension(SocketsState sockets, string? pinnedOrigin, ReadOnlyMemory<byte> payload)
    {
        ArgumentNullException.ThrowIfNull(sockets);
        List<IDaemonEffect> effects = [];
        foreach (var connection in sockets.Connections)
        {
            if (IsExtensionPeer(connection, pinnedOrigin))
                effects.Add(new SendFrame(connection.SocketId, payload));
        }
        return effects;
    }
}
