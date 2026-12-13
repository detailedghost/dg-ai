using Dg.Daemon.Host;
using Dg.Daemon.Http;
using Dg.Daemon.Sessions;
using Dg.Daemon.State;

namespace Dg.Daemon.Sockets;

public sealed record UpgradeDecision(DaemonResponse? Refusal, string? PinOrigin);

public static class WsUpgrade
{
    public static UpgradeDecision Decide(DaemonRequest head, MessageFacts facts, int port, SessionsState sessions)
    {
        ArgumentNullException.ThrowIfNull(head);
        ArgumentNullException.ThrowIfNull(sessions);
        var origin = head.Header("Origin");
        if (Origin.IsLocalPageOrigin(origin, port))
            return new UpgradeDecision(Origin.RequireLocalPageOrigin(head, port, sessions.TokenIsLive), null);
        return Guards.RequireExtensionOrigin(head, facts) is { } refusal
            ? new UpgradeDecision(refusal, null)
            : new UpgradeDecision(null, origin);
    }

    public static bool CanUpgrade(DaemonRequest head) =>
        head.Header("Sec-WebSocket-Key") is { Length: > 0 }
        && string.Equals(head.Header("Upgrade"), "websocket", StringComparison.OrdinalIgnoreCase)
        && head.Header("Sec-WebSocket-Version") == "13";
}
