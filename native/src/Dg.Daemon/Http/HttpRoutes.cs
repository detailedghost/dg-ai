using Dg.Daemon.Host;
using Dg.Daemon.Settings;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public enum RouteId
{
    Health,
    Status,
    Page,
    Start,
    Attach,
    ChatCode,
    ChatExchange,
    SessionsClear,
    SessionsLocal,
    WsUpgrade,
    CliUpgrade,
    SecretIntakeGet,
    SecretIntakePost,
    ServiceApi,
    AssetUpload,
    AssetGet,
    AssetDelete,
    Jobs,
    JobCredentials,
    Overwatch,
    SettingsCode,
    SettingsSession,
    SettingsData,
    SettingsSites,
    Reserved,
}

public sealed record HttpRoute(
    RouteId Id,
    string? Method,
    string Path,
    bool BeforeHostGuard = false,
    long? BodyCap = null,
    bool NeedsLastError = false,
    bool NeedsOwner = false,
    bool NeedsPinned = false,
    bool NeedsRandom = false,
    bool Prefix = false,
    bool NeedsJobsConfig = false,
    bool NeedsPhiSites = false
);

public static class HttpRoutes
{
    public static long JsonBodyCap => ChatFormat.MaxAssetBytes;

    public const long ExchangeBodyCap = 1024;

    public static IReadOnlyList<HttpRoute> Table { get; } =
        [
            new(RouteId.Health, null, ChatFormat.HealthPath, BeforeHostGuard: true),
            new(RouteId.Health, null, ChatFormat.LegacyHealthPath, BeforeHostGuard: true),
            new(RouteId.Status, "GET", ChatFormat.StatusPath, NeedsLastError: true, NeedsPinned: true),
            new(RouteId.Page, "GET", "/chat"),
            new(RouteId.Page, "GET", "/board"),
            new(RouteId.Page, "GET", "/secret"),
            new(RouteId.Page, "GET", SettingsRoutes.PagePath),
            new(RouteId.Page, "GET", "/chat.js"),
            new(RouteId.Page, "GET", "/board.js"),
            new(RouteId.Page, "GET", "/secret.js"),
            new(RouteId.Page, "GET", "/settings.js"),
            new(RouteId.SettingsCode, "POST", SettingsRoutes.CodePath, NeedsOwner: true, NeedsRandom: true),
            new(RouteId.SettingsSession, "POST", "/settings/session"),
            new(RouteId.SettingsData, "GET", "/settings/data", NeedsPhiSites: true),
            new(RouteId.SettingsSites, "POST", "/settings/sites"),
            new(RouteId.Start, "POST", ChatFormat.StartPath, BodyCap: JsonBodyCap, NeedsOwner: true),
            new(RouteId.Attach, "POST", SessionConnect.AttachPath, BodyCap: JsonBodyCap),
            new(RouteId.ChatCode, "POST", SessionConnect.CodePath, BodyCap: JsonBodyCap, NeedsOwner: true, NeedsPinned: true, NeedsRandom: true),
            new(RouteId.ChatExchange, "POST", SessionConnect.ExchangePath, BodyCap: ExchangeBodyCap),
            new(RouteId.SecretIntakeGet, "GET", CredentialsFormat.SecretIntakePath),
            new(RouteId.SecretIntakePost, "POST", CredentialsFormat.SecretIntakePath),
            new(RouteId.Reserved, null, CredentialsFormat.SecretIntakePath),
            new(RouteId.SessionsClear, "POST", SessionConnect.SessionsClearPath, NeedsOwner: true, NeedsPinned: true),
            new(RouteId.SessionsLocal, "GET", SessionConnect.SessionsLocalPath, NeedsOwner: true),
            new(RouteId.WsUpgrade, null, ChatFormat.WsPath, NeedsPinned: true),
            new(RouteId.CliUpgrade, null, ChatFormat.CliPath),
            new(RouteId.AssetUpload, "POST", ChatFormat.AssetsPath, BodyCap: ChatFormat.MaxAssetBytes),
            new(RouteId.AssetGet, "GET", ChatFormat.AssetsPath, Prefix: true),
            new(RouteId.AssetDelete, "DELETE", ChatFormat.AssetsPath, Prefix: true),
            new(RouteId.Reserved, null, ChatFormat.AssetsPath),
            new(RouteId.Reserved, null, ChatFormat.AssetsPath, Prefix: true),
            new(RouteId.Overwatch, null, Dg.Daemon.Overwatch.OverwatchRoutes.BoardPath, NeedsPinned: true),
            new(RouteId.Overwatch, null, Dg.Daemon.Overwatch.OverwatchRoutes.ActionPath, NeedsPinned: true),
            new(RouteId.ServiceApi, null, ChatFormat.ServiceApiCredentialsPath),
            new(RouteId.Jobs, null, ChatFormat.JobsPath, NeedsOwner: true, NeedsPinned: true, NeedsJobsConfig: true),
            new(RouteId.Jobs, null, ChatFormat.JobsPath, NeedsOwner: true, NeedsPinned: true, Prefix: true, NeedsJobsConfig: true),
        ];

    public static HttpRoute? Find(IReadOnlyList<HttpRoute> table, DaemonRequest head)
    {
        foreach (var route in table)
        {
            if (Matches(route, head))
                return route;
        }
        return null;
    }

    private static bool Matches(HttpRoute route, DaemonRequest head) =>
        (route.Method is null || string.Equals(route.Method, head.Method, StringComparison.Ordinal))
        && (
            route.Prefix
                ? head.Path.Length > route.Path.Length
                    && head.Path[route.Path.Length] == '/'
                    && head.Path.StartsWith(route.Path, StringComparison.Ordinal)
                : string.Equals(route.Path, head.Path, StringComparison.Ordinal)
        );
}
