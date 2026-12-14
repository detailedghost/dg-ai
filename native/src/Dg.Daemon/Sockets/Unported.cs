using Dg.Daemon.Relay;

namespace Dg.Daemon.Sockets;

internal static class Unported
{
    public static bool Is(string type) =>
        type.StartsWith("cli-", StringComparison.Ordinal)
            && type is not ("cli-recv" or "cli-ack" or "cli-send" or "cli-progress" or "cli-manifest-publish")
            && RelayRoutes.Find(type) is not { Role: RelayRole.CliRequest or RelayRole.CliCancel }
        || type is "command-invocation" or "overwatch-open-result";
}
