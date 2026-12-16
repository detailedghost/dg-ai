namespace Dg.Daemon.Sockets;

public static class SubagentMention
{
    private const int MaxNameChars = 128;

    public static string? Resolve(string body, IReadOnlyList<string> subagentNames)
    {
        ArgumentNullException.ThrowIfNull(body);
        ArgumentNullException.ThrowIfNull(subagentNames);
        if (subagentNames.Count == 0)
            return null;
        for (var at = body.IndexOf('@', StringComparison.Ordinal); at >= 0; at = body.IndexOf('@', at + 1))
        {
            var start = at + 1;
            if (start >= body.Length || !char.IsAsciiLetterOrDigit(body[start]))
                continue;
            var end = start + 1;
            while (end < body.Length && end - start < MaxNameChars && IsNameChar(body[end]))
                end++;
            var name = body[start..end];
            foreach (var known in subagentNames)
            {
                if (string.Equals(known, name, StringComparison.Ordinal))
                    return name;
            }
        }
        return null;
    }

    private static bool IsNameChar(char c) => char.IsAsciiLetterOrDigit(c) || c is '_' or '-';
}
