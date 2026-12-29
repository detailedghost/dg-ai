using System.Net;

namespace Dg.Daemon.Track;

public static class FeedUrls
{
    public static bool TryCanonical(string raw, out Uri uri, out string? error)
    {
        ArgumentNullException.ThrowIfNull(raw);
        uri = null!;
        var text = raw.Trim();
        if (text.Length == 0 || text.StartsWith('-'))
        {
            error = "a feed url is required";
            return false;
        }
        if (!Uri.TryCreate(text, UriKind.Absolute, out var parsed))
        {
            error = "the feed url is not absolute";
            return false;
        }
        if (!string.Equals(parsed.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
        {
            error = "the feed url must be https";
            return false;
        }
        if (!string.IsNullOrEmpty(parsed.UserInfo))
        {
            error = "the feed url must not carry a user name or password";
            return false;
        }
        if (parsed.Host.Length == 0 || FeedAddresses.IsBlockedHost(parsed.IdnHost))
        {
            error = "the feed url host is not allowed";
            return false;
        }
        if (IPAddress.TryParse(parsed.IdnHost, out var literal) && FeedAddresses.IsPrivate(literal))
        {
            error = "the feed url must not be a private, loopback or link-local address";
            return false;
        }
        if (!Uri.TryCreate(CanonicalText(parsed), UriKind.Absolute, out uri!))
        {
            error = "the feed url is not absolute";
            return false;
        }
        error = null;
        return true;
    }

    public static string? Guard(Uri uri, bool redirect = true)
    {
        ArgumentNullException.ThrowIfNull(uri);
        if (!string.Equals(uri.Scheme, Uri.UriSchemeHttps, StringComparison.OrdinalIgnoreCase))
            return redirect ? "redirect is not https" : "the feed url must be https";
        if (
            !string.IsNullOrEmpty(uri.UserInfo)
            || uri.Host.Length == 0
            || FeedAddresses.IsBlockedHost(uri.IdnHost)
        )
            return redirect ? "redirect host is not allowed" : "the feed url host is not allowed";
        if (IPAddress.TryParse(uri.IdnHost, out var literal) && FeedAddresses.IsPrivate(literal))
            return redirect
                ? "redirect is a private, loopback or link-local address"
                : "the feed url must not be a private, loopback or link-local address";
        return null;
    }

    private static string CanonicalText(Uri uri) =>
        uri.GetComponents(
            UriComponents.Scheme
                | UriComponents.Host
                | UriComponents.Port
                | UriComponents.Path
                | UriComponents.Query,
            UriFormat.UriEscaped
        );
}
