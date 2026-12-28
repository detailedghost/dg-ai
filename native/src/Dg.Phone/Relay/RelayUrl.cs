using System.Text;

namespace Dg.Phone.Relay;

public static class RelayUrl
{
    public static string? Normalize(string url)
    {
        ArgumentNullException.ThrowIfNull(url);
        var text = url.Contains("://", StringComparison.Ordinal) ? url : $"wss://{url}";
        if (!Uri.TryCreate(text, UriKind.Absolute, out var uri) || uri.Host.Length == 0)
            return null;
        var scheme = uri.Scheme switch
        {
            "ws" or "http" => "ws",
            "wss" or "https" => "wss",
            _ => null,
        };
        if (scheme is null)
            return null;
        if (scheme == "ws" && !IsLoopback(uri))
            return null;
        var builder = new StringBuilder(text.Length).Append(scheme).Append("://");
        builder.Append(uri.Host.ToLowerInvariant());
        if (uri.Port != (scheme == "ws" ? 80 : 443))
            builder.Append(':').Append(uri.Port);
        AppendPath(builder, uri.AbsolutePath);
        AppendQuery(builder, uri.Query);
        return builder.ToString();
    }

    private static void AppendPath(StringBuilder builder, string path)
    {
        var start = builder.Length;
        var previousSlash = false;
        foreach (var c in path)
        {
            if (c == '/' && previousSlash)
                continue;
            previousSlash = c == '/';
            builder.Append(c);
        }
        if (builder.Length > start && builder[^1] == '/')
            builder.Length--;
    }

    private static void AppendQuery(StringBuilder builder, string query)
    {
        if (query.Length <= 1)
            return;
        var parts = query[1..].Split('&', StringSplitOptions.RemoveEmptyEntries);
        for (var i = 1; i < parts.Length; i++)
        {
            var part = parts[i];
            var j = i - 1;
            while (j >= 0 && Name(parts[j]).CompareTo(Name(part), StringComparison.Ordinal) > 0)
            {
                parts[j + 1] = parts[j];
                j--;
            }
            parts[j + 1] = part;
        }
        builder.Append('?').AppendJoin('&', parts);
    }

    private static ReadOnlySpan<char> Name(string part)
    {
        var equals = part.IndexOf('=', StringComparison.Ordinal);
        return equals < 0 ? part : part.AsSpan(0, equals);
    }

    private static bool IsLoopback(Uri uri)
    {
        var host = uri.DnsSafeHost;
        return host.Equals("localhost", StringComparison.OrdinalIgnoreCase)
            || host.Equals("127.0.0.1", StringComparison.Ordinal)
            || host.Equals("::1", StringComparison.OrdinalIgnoreCase);
    }
}
