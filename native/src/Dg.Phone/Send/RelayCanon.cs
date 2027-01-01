using System.Buffers;
using System.Globalization;
using System.Text;
using Dg.Phone.Relay;

namespace Dg.Phone.Send;

internal static class RelayCanon
{
    private const string Scheme = "wss";

    private static readonly SearchValues<char> Delimiters = SearchValues.Create("/\\?#");
    private static readonly UTF8Encoding StrictUtf8 = new(encoderShouldEmitUTF8Identifier: false, throwOnInvalidBytes: true);

    public static string? Canonical(string url)
    {
        ArgumentNullException.ThrowIfNull(url);
        return Wss(url) ?? Loopback(url);
    }

    public static string? CanonicalWss(string url)
    {
        ArgumentNullException.ThrowIfNull(url);
        return Wss(url);
    }

    private static string? Loopback(string url) =>
        url.AsSpan().TrimStart().StartsWith("ws://", StringComparison.OrdinalIgnoreCase)
        && RelayUrl.Normalize(url.Trim()) is { } normalized
        && normalized.StartsWith("ws://", StringComparison.Ordinal)
            ? normalized
            : null;

    private static string? Wss(string url)
    {
        var text = Clean(url);
        if (!text.StartsWith(Scheme + ":", StringComparison.OrdinalIgnoreCase))
            return null;
        var rest = text.AsSpan(Scheme.Length + 1).TrimStart(['/', '\\']);
        var end = rest.IndexOfAny(Delimiters);
        var authority = end < 0 ? rest : rest[..end];
        var tail = end < 0 ? default : rest[end..];
        if (!Authority(authority, out var host, out var port, out var credentials))
            return null;
        var (path, query) = Tail(tail);
        var origin = $"{Scheme}://{host}{port}";
        if (path == "/" && query is null or "")
            return origin;
        return credentials ? null : origin + (query is null ? path : $"{path}?{query}");
    }

    private static string Clean(string url)
    {
        var builder = new StringBuilder(url.Length);
        foreach (var c in url)
        {
            if (c is not ('\t' or '\n' or '\r'))
                builder.Append(c);
        }
        var trimmed = 0;
        while (trimmed < builder.Length && builder[trimmed] <= ' ')
            trimmed++;
        var length = builder.Length;
        while (length > trimmed && builder[length - 1] <= ' ')
            length--;
        return builder.ToString(trimmed, length - trimmed);
    }

    private static bool Authority(
        ReadOnlySpan<char> authority,
        out string host,
        out string port,
        out bool credentials
    )
    {
        host = port = "";
        var at = authority.LastIndexOf('@');
        var userinfo = at < 0 ? default : authority[..at];
        credentials = userinfo.Length > 0 && !userinfo.SequenceEqual(":");
        var hostPort = at < 0 ? authority : authority[(at + 1)..];
        var colon = hostPort.LastIndexOf(':');
        var name = colon < 0 ? hostPort : hostPort[..colon];
        var digits = colon < 0 ? default : hostPort[(colon + 1)..];
        if (!Unescape(name, out var decoded) || decoded.Length == 0)
            return false;
        var ascii = decoded;
        if (!Ascii.IsValid(decoded) && !ToAscii(decoded, out ascii))
            return false;
        foreach (var c in ascii)
        {
            if (!(char.IsAsciiLetterOrDigit(c) || c is '.' or '-'))
                return false;
        }
        if (digits.Length > 0)
        {
            if (
                !int.TryParse(digits, NumberStyles.None, CultureInfo.InvariantCulture, out var number)
                || number > 65535
            )
                return false;
            if (number != 443)
                port = $":{number.ToString(CultureInfo.InvariantCulture)}";
        }
        host = ascii.ToLowerInvariant();
        return NumericHost(host, out host);
    }

    private static bool NumericHost(string host, out string result)
    {
        result = host;
        var parts = host.Split('.');
        var count = parts.Length > 1 && parts[^1].Length == 0 ? parts.Length - 1 : parts.Length;
        var last = parts[count - 1];
        var hex = last.Length >= 2 && last[0] == '0' && last[1] is 'x' or 'X';
        if (last.Length == 0 || !(hex ? last[2..].All(char.IsAsciiHexDigit) : last.All(char.IsAsciiDigit)))
            return true;
        if (count > 4)
            return false;
        ulong address = 0;
        for (var i = 0; i < count; i++)
        {
            if (!Part(parts[i], out var value))
                return false;
            if (i < count - 1)
            {
                if (value > 255)
                    return false;
                address |= value << (8 * (3 - i));
            }
            else
            {
                if (value >= 1UL << (8 * (5 - count)))
                    return false;
                address |= value;
            }
        }
        result = $"{address >> 24}.{(address >> 16) & 255}.{(address >> 8) & 255}.{address & 255}";
        return true;
    }

    private static bool Part(string text, out ulong value)
    {
        value = 0;
        if (text.Length == 0)
            return false;
        var style = NumberStyles.None;
        var digits = text;
        if (text.Length >= 2 && text[0] == '0' && text[1] is 'x' or 'X')
        {
            style = NumberStyles.AllowHexSpecifier;
            digits = text[2..];
            if (digits.Length == 0)
                return true;
        }
        else if (text.Length > 1 && text[0] == '0')
        {
            value = 0;
            foreach (var c in text[1..])
            {
                if (c is < '0' or > '7')
                    return false;
                value = value * 8 + (ulong)(c - '0');
                if (value > uint.MaxValue)
                    return false;
            }
            return true;
        }
        return ulong.TryParse(digits, style, CultureInfo.InvariantCulture, out value) && value <= uint.MaxValue;
    }

    private static bool Unescape(ReadOnlySpan<char> name, out string decoded)
    {
        decoded = name.ToString();
        if (!name.Contains('%'))
            return true;
        try
        {
            var bytes = StrictUtf8.GetBytes(decoded);
            var length = 0;
            for (var i = 0; i < bytes.Length; i++)
            {
                if (bytes[i] == '%' && i + 2 < bytes.Length && char.IsAsciiHexDigit((char)bytes[i + 1]) && char.IsAsciiHexDigit((char)bytes[i + 2]))
                {
                    bytes[length++] = byte.Parse(bytes.AsSpan(i + 1, 2), NumberStyles.AllowHexSpecifier, CultureInfo.InvariantCulture);
                    i += 2;
                }
                else
                    bytes[length++] = bytes[i];
            }
            decoded = StrictUtf8.GetString(bytes, 0, length);
            return true;
        }
        catch (ArgumentException)
        {
            return false;
        }
    }

    private static bool ToAscii(string name, out string ascii)
    {
        try
        {
            ascii = new IdnMapping().GetAscii(name);
            return true;
        }
        catch (ArgumentException)
        {
            ascii = "";
            return false;
        }
    }

    private static (string Path, string? Query) Tail(ReadOnlySpan<char> tail)
    {
        var hash = tail.IndexOf('#');
        if (hash >= 0)
            tail = tail[..hash];
        var mark = tail.IndexOf('?');
        string? query = mark < 0 ? null : Encode(tail[(mark + 1)..], query: true);
        var rawPath = (mark < 0 ? tail : tail[..mark]).ToString().Replace('\\', '/');
        List<string> segments = [];
        var parts = rawPath.Length == 0 ? [""] : rawPath[1..].Split('/');
        for (var i = 0; i < parts.Length; i++)
        {
            var last = i == parts.Length - 1;
            if (IsDot(parts[i], twice: true))
            {
                if (segments.Count > 0)
                    segments.RemoveAt(segments.Count - 1);
                if (last)
                    segments.Add("");
            }
            else if (IsDot(parts[i], twice: false))
            {
                if (last)
                    segments.Add("");
            }
            else
                segments.Add(Encode(parts[i], query: false));
        }
        var path = "/" + string.Join('/', segments);
        if (path.Length > 1 && path[^1] == '/')
            path = path[..^1];
        return (path, query);
    }

    private static bool IsDot(string segment, bool twice) =>
        twice
            ? segment.Equals("..", StringComparison.Ordinal)
                || segment.Equals(".%2e", StringComparison.OrdinalIgnoreCase)
                || segment.Equals("%2e.", StringComparison.OrdinalIgnoreCase)
                || segment.Equals("%2e%2e", StringComparison.OrdinalIgnoreCase)
            : segment.Equals(".", StringComparison.Ordinal)
                || segment.Equals("%2e", StringComparison.OrdinalIgnoreCase);

    private static string Encode(ReadOnlySpan<char> text, bool query)
    {
        var builder = new StringBuilder(text.Length);
        Span<byte> bytes = stackalloc byte[4];
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (c > ' ' && c < '\u007f' && !Escaped(c, query))
            {
                builder.Append(c);
                continue;
            }
            var length = char.IsHighSurrogate(c) && i + 1 < text.Length ? 2 : 1;
            var count = Encoding.UTF8.GetBytes(text.Slice(i, length), bytes);
            for (var b = 0; b < count; b++)
                builder.Append('%').Append(bytes[b].ToString("X2", CultureInfo.InvariantCulture));
            i += length - 1;
        }
        return builder.ToString();
    }

    private static bool Escaped(char c, bool query) =>
        c is '"' or '<' or '>' || (query ? c is '\'' : c is '`' or '{' or '}');
}
