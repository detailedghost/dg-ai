using Dg.Daemon.Host;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public enum RouteId
{
    Health,
    Status,
}

public sealed record HttpRoute(
    RouteId Id,
    string? Method,
    string Path,
    bool BeforeHostGuard = false,
    long? BodyCap = null,
    bool NeedsLastError = false
);

public static class HttpRoutes
{
    public static long JsonBodyCap => ChatFormat.MaxAssetBytes;

    public static IReadOnlyList<HttpRoute> Table { get; } =
        [
            new(RouteId.Health, null, ChatFormat.HealthPath, BeforeHostGuard: true),
            new(RouteId.Health, null, ChatFormat.LegacyHealthPath, BeforeHostGuard: true),
            new(RouteId.Status, "GET", ChatFormat.StatusPath, NeedsLastError: true),
        ];

    public static HttpRoute? Find(IReadOnlyList<HttpRoute> table, DaemonRequest head)
    {
        foreach (var route in table)
        {
            if (
                string.Equals(route.Path, head.Path, StringComparison.Ordinal)
                && (route.Method is null || string.Equals(route.Method, head.Method, StringComparison.Ordinal))
            )
                return route;
        }
        return null;
    }
}
