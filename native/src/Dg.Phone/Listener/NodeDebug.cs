namespace Dg.Phone.Listener;

internal static class NodeDebug
{
    public static bool Enabled(string? value, string section)
    {
        if (string.IsNullOrEmpty(value))
            return false;
        foreach (var raw in value.Split(','))
        {
            var pattern = raw.Trim();
            if (pattern.Length == 0)
                continue;
            if (pattern == "*")
                return true;
            if (pattern.EndsWith('*'))
            {
                if (section.StartsWith(pattern[..^1], StringComparison.OrdinalIgnoreCase))
                    return true;
            }
            else if (string.Equals(pattern, section, StringComparison.OrdinalIgnoreCase))
            {
                return true;
            }
        }
        return false;
    }

    public static string Line(string section, int pid, string message) =>
        $"{section.ToUpperInvariant()} {pid}: {message}";
}
