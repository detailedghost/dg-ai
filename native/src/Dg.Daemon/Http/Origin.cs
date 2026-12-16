using Dg.Daemon.Host;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Http;

public static class Origin
{
    public const string ChromeExtensionOrigin = "chrome-extension://gnjpjelfpbmfphhloebocaafhkfmflhd";

    private const string ExtensionSuffix = "-extension";
    private const string BearerPrefix = "Bearer ";

    public static bool IsExtensionOrigin(string? origin) =>
        TryScheme(origin, out var scheme)
        && scheme.Length > ExtensionSuffix.Length
        && scheme.EndsWith(ExtensionSuffix, StringComparison.Ordinal)
        && char.IsAsciiLetter(scheme[0]);

    public static bool IsTrustedExtensionOrigin(string? origin) =>
        IsExtensionOrigin(origin)
        && (!TryScheme(origin, out var scheme) || scheme != "chrome-extension" || origin == ChromeExtensionOrigin);

    public static bool IsBrowserOrigin(string? origin) => HostGuard.IsBrowserOrigin(origin);

    public static bool IsLocalPageOrigin(string? origin, int port) =>
        !string.IsNullOrEmpty(origin)
        && Uri.TryCreate(origin, UriKind.Absolute, out var uri)
        && uri.Scheme == "http"
        && uri.Host is "127.0.0.1" or "localhost"
        && !uri.IsDefaultPort
        && uri.Port == port;

    public static string? BearerToken(DaemonRequest head) =>
        head.Header("Authorization") is { } authorization && authorization.StartsWith(BearerPrefix, StringComparison.Ordinal)
            ? authorization[BearerPrefix.Length..]
            : null;

    public static bool ClaimsLocalPage(DaemonRequest head, int port) =>
        head.Header("Origin") is { } origin ? IsLocalPageOrigin(origin, port) : PresentedToken(head) is not null;

    public static DaemonResponse? RequireLocalPageOrigin(DaemonRequest head, int port, Func<string, bool> isLiveToken)
    {
        if (head.Header("Origin") is { } origin && !IsLocalPageOrigin(origin, port))
            return HttpAnswers.Refuse(400, "refused");
        var token = PresentedToken(head);
        return token is null || !isLiveToken(token) ? HttpAnswers.Refuse(403, "refused") : null;
    }

    private static string? PresentedToken(DaemonRequest head) =>
        BearerToken(head) ?? (head.Path == ChatFormat.WsPath ? QueryString.Get(head.Query, "token") : null);

    private static bool TryScheme(string? origin, out string scheme)
    {
        scheme = "";
        if (string.IsNullOrEmpty(origin) || !Uri.TryCreate(origin, UriKind.Absolute, out var uri))
            return false;
        scheme = uri.Scheme;
        return true;
    }
}
