namespace Dg.Daemon.Sockets;

internal static class Unported
{
    public static bool Is(string type) =>
        type.StartsWith("cli-", StringComparison.Ordinal)
        || type
            is "pw-ext-credential-store"
                or "pw-ext-credential-read"
                or "pw-ext-stop"
                or "inbox-browser-result"
                or "proto-browser-result"
                or "proto-browser-progress"
                or "pw-ext-browser-result"
                or "command-invocation"
                or "overwatch-open-result";
}
