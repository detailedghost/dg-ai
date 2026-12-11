using Dg.Daemon.Host;

namespace Dg.Daemon.Http;

public static class HttpAnswers
{
    public static DaemonResponse Refused { get; } =
        DaemonResponse.Text(400, "refused: Host header is not the loopback authority");

    public static DaemonResponse NotFound { get; } = DaemonResponse.Text(404, "not found");

    public static DaemonResponse NoContent { get; } = DaemonResponse.Empty(204);

    public static DaemonResponse PayloadTooLarge { get; } = DaemonResponse.Empty(413);
}
