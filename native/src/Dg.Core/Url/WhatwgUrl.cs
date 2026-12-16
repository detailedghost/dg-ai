using System.Diagnostics.CodeAnalysis;
using System.Text;

namespace Dg.Core.Url;

/// <summary>An http or https URL as Bun <c>new URL()</c> parses it, with the hash cleared.</summary>
public sealed record WhatwgUrl
{
    private readonly string _userInfo;

    private WhatwgUrl(string protocol, string userInfo, string hostname, string port, string pathname, string? query)
    {
        Protocol = protocol;
        _userInfo = userInfo;
        Hostname = hostname;
        Port = port;
        Pathname = pathname;
        Search = string.IsNullOrEmpty(query) ? string.Empty : $"?{query}";
        Host = port.Length == 0 ? hostname : $"{hostname}:{port}";
        Origin = $"{protocol}//{Host}";
        Href = $"{protocol}//{userInfo}{Host}{pathname}{(query is null ? string.Empty : $"?{query}")}";
    }

    public string Protocol { get; }

    public string Hostname { get; }

    public string Port { get; }

    public string Host { get; }

    public string Pathname { get; }

    public string Search { get; }

    public string Origin { get; }

    public string Href { get; }

    public override string ToString() => Origin;

    public bool Equals(WhatwgUrl? other) => other is not null && string.Equals(Href, other.Href, StringComparison.Ordinal);

    public override int GetHashCode() => StringComparer.Ordinal.GetHashCode(Href);

    public static bool TryParse(string? input, [NotNullWhen(true)] out WhatwgUrl? url)
    {
        url = null;
        if (input is null)
            return false;
        var text = Clean(input);
        if (!TryScheme(text, out var scheme, out var at))
            return false;
        while (at < text.Length && text[at] is '/' or '\\')
            at++;
        var authorityEnd = at;
        while (authorityEnd < text.Length && text[authorityEnd] is not ('/' or '\\' or '?' or '#'))
            authorityEnd++;
        var authority = text.AsSpan(at, authorityEnd - at);
        var userInfo = string.Empty;
        var sign = authority.LastIndexOf('@');
        if (sign >= 0)
        {
            userInfo = UserInfo(authority[..sign]);
            authority = authority[(sign + 1)..];
        }
        if (!TrySplitHostPort(authority, out var hostText, out var portText))
            return false;
        if (!WhatwgHost.TryParse(hostText, out var hostname))
            return false;
        if (!TryPort(portText, scheme, out var port))
            return false;
        var pathEnd = authorityEnd;
        while (pathEnd < text.Length && text[pathEnd] is not ('?' or '#'))
            pathEnd++;
        var pathname = Path(text.AsSpan(authorityEnd, pathEnd - authorityEnd));
        string? query = null;
        if (pathEnd < text.Length && text[pathEnd] == '?')
        {
            var queryEnd = text.IndexOf('#', pathEnd);
            query = Encode(text.AsSpan(pathEnd + 1, (queryEnd < 0 ? text.Length : queryEnd) - pathEnd - 1), IsQueryByte);
        }
        url = new WhatwgUrl($"{scheme}:", userInfo, hostname, port, pathname, query);
        return true;
    }

    private static string Clean(string input)
    {
        var start = 0;
        var end = input.Length;
        while (start < end && input[start] <= ' ')
            start++;
        while (end > start && input[end - 1] <= ' ')
            end--;
        var builder = new StringBuilder(end - start);
        for (var i = start; i < end; i++)
        {
            if (input[i] is not ('\t' or '\n' or '\r'))
                builder.Append(input[i]);
        }
        return builder.ToString();
    }

    private static bool TryScheme(string text, out string scheme, out int after)
    {
        scheme = string.Empty;
        after = 0;
        if (text.Length == 0 || !char.IsAsciiLetter(text[0]))
            return false;
        var at = 1;
        while (at < text.Length && (char.IsAsciiLetterOrDigit(text[at]) || text[at] is '+' or '-' or '.'))
            at++;
        if (at >= text.Length || text[at] != ':')
            return false;
        scheme = text[..at].ToLowerInvariant();
        after = at + 1;
        return scheme is "http" or "https";
    }

    private static bool TrySplitHostPort(ReadOnlySpan<char> authority, out string host, out ReadOnlySpan<char> port)
    {
        host = string.Empty;
        port = [];
        int colon;
        if (authority.Length > 0 && authority[0] == '[')
        {
            var close = authority.IndexOf(']');
            if (close < 0)
                return false;
            colon = close + 1;
            if (colon < authority.Length && authority[colon] != ':')
                return false;
        }
        else
            colon = authority.IndexOf(':');
        if (colon < 0 || colon >= authority.Length)
        {
            host = authority.ToString();
            return host.Length > 0;
        }
        host = authority[..colon].ToString();
        port = authority[(colon + 1)..];
        return host.Length > 0;
    }

    private static bool TryPort(ReadOnlySpan<char> text, string scheme, out string port)
    {
        port = string.Empty;
        var value = 0;
        foreach (var c in text)
        {
            if (!char.IsAsciiDigit(c))
                return false;
            value = value * 10 + (c - '0');
            if (value > 65_535)
                return false;
        }
        if (text.Length == 0 || (scheme == "http" && value == 80) || (scheme == "https" && value == 443))
            return true;
        port = value.ToString(System.Globalization.CultureInfo.InvariantCulture);
        return true;
    }

    private static string UserInfo(ReadOnlySpan<char> text)
    {
        var colon = text.IndexOf(':');
        var user = Encode(colon < 0 ? text : text[..colon], IsUserInfoByte);
        var password = colon < 0 ? string.Empty : Encode(text[(colon + 1)..], IsUserInfoByte);
        if (user.Length == 0 && password.Length == 0)
            return string.Empty;
        return password.Length == 0 ? $"{user}@" : $"{user}:{password}@";
    }

    private static string Path(ReadOnlySpan<char> text)
    {
        if (text.Length > 0 && text[0] is '/' or '\\')
            text = text[1..];
        var segments = new List<string>();
        while (true)
        {
            var end = text.IndexOfAny('/', '\\');
            var last = end < 0;
            var segment = Encode(last ? text : text[..end], IsPathByte);
            if (IsDoubleDot(segment))
            {
                if (segments.Count > 0)
                    segments.RemoveAt(segments.Count - 1);
                if (last)
                    segments.Add(string.Empty);
            }
            else if (IsSingleDot(segment))
            {
                if (last)
                    segments.Add(string.Empty);
            }
            else
                segments.Add(segment);
            if (last)
                break;
            text = text[(end + 1)..];
        }
        return $"/{string.Join('/', segments)}";
    }

    private static bool IsSingleDot(string segment) =>
        segment == "." || segment.Equals("%2e", StringComparison.OrdinalIgnoreCase);

    private static bool IsDoubleDot(string segment) =>
        segment == ".."
        || segment.Equals(".%2e", StringComparison.OrdinalIgnoreCase)
        || segment.Equals("%2e.", StringComparison.OrdinalIgnoreCase)
        || segment.Equals("%2e%2e", StringComparison.OrdinalIgnoreCase);

    private static bool IsControlByte(byte b) => b < 0x20 || b > 0x7E;

    private static bool IsQueryByte(byte b) => IsControlByte(b) || b is (byte)' ' or (byte)'"' or (byte)'#' or (byte)'<' or (byte)'>' or (byte)'\'';

    private static bool IsPathByte(byte b) =>
        IsControlByte(b) || b is (byte)' ' or (byte)'"' or (byte)'#' or (byte)'<' or (byte)'>' or (byte)'?' or (byte)'`' or (byte)'{' or (byte)'}' or (byte)'^';

    private static bool IsUserInfoByte(byte b) =>
        IsPathByte(b) || b is (byte)'/' or (byte)':' or (byte)';' or (byte)'=' or (byte)'@' or (byte)'[' or (byte)'\\' or (byte)']' or (byte)'|';

    private static string Encode(ReadOnlySpan<char> text, Func<byte, bool> encoded)
    {
        var bytes = Encoding.UTF8.GetBytes(text.ToArray());
        var builder = new StringBuilder(bytes.Length);
        foreach (var b in bytes)
        {
            if (encoded(b))
                builder.Append('%').Append(b.ToString("X2", System.Globalization.CultureInfo.InvariantCulture));
            else
                builder.Append((char)b);
        }
        return builder.ToString();
    }
}
