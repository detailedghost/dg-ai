namespace Dg.Phone.Listener;

internal static class NodeDebug
{
    public static bool Enabled(string? value, string section)
    {
        if (string.IsNullOrEmpty(value))
            return false;
        foreach (var pattern in value.Split(','))
        {
            if (Glob(pattern, section))
                return true;
        }
        return false;
    }

    public static string Line(string section, int pid, string message) =>
        $"{section.ToUpperInvariant()} {pid}: {message}";

    private static bool Glob(string pattern, string text)
    {
        var p = 0;
        var t = 0;
        var star = -1;
        var mark = 0;
        while (t < text.Length)
        {
            if (p < pattern.Length && pattern[p] == '*')
            {
                star = p++;
                mark = t;
            }
            else if (
                p < pattern.Length
                && char.ToUpperInvariant(pattern[p]) == char.ToUpperInvariant(text[t])
            )
            {
                p++;
                t++;
            }
            else if (star >= 0)
            {
                p = star + 1;
                t = ++mark;
            }
            else
            {
                return false;
            }
        }
        while (p < pattern.Length && pattern[p] == '*')
            p++;
        return p == pattern.Length;
    }
}
