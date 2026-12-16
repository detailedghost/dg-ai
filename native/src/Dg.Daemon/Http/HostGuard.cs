using Dg.Core.Json;

namespace Dg.Daemon.Http;

public static class HostGuard
{
    public static bool IsLoopbackHost(string? hostHeader, int port)
    {
        if (string.IsNullOrEmpty(hostHeader))
            return false;
        var authority = JsWhiteSpace.Trim(hostHeader).ToLowerInvariant();
        return authority == $"127.0.0.1:{port}" || authority == $"localhost:{port}" || authority == $"[::1]:{port}";
    }

    public static bool IsBrowserOrigin(string? origin) =>
        !string.IsNullOrEmpty(origin)
        && Uri.TryCreate(origin, UriKind.Absolute, out var uri)
        && uri.Scheme is "http" or "https";
}
