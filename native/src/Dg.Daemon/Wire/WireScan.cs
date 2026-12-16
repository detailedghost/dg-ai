namespace Dg.Daemon.Wire;

internal static class WireScan
{
    public static bool IsDigit(char c) => c is >= '0' and <= '9';

    public static bool IsLowerAlnum(char c) => c is (>= 'a' and <= 'z') or (>= '0' and <= '9');

    public static bool IsWordChar(char c) => c is (>= 'a' and <= 'z') or (>= 'A' and <= 'Z') or (>= '0' and <= '9') or '_';

    public static bool IsPwName(string text)
    {
        if (text.Length is < 1 or > 64 || !IsLowerAlnum(text[0]))
            return false;
        for (var i = 1; i < text.Length; i++)
        {
            if (!IsLowerAlnum(text[i]) && text[i] is not ('.' or '_' or '-'))
                return false;
        }
        return true;
    }

    public static bool IsSite(string text)
    {
        if (text.Length is < 1 or > 253 || !IsLowerAlnum(text[0]) || !IsLowerAlnum(text[^1]))
            return false;
        for (var i = 1; i < text.Length - 1; i++)
        {
            if (!IsLowerAlnum(text[i]) && text[i] is not ('.' or '-'))
                return false;
        }
        return true;
    }

    public static bool IsCredentialName(string text)
    {
        if (text.Length is < 1 or > 128 || !IsLowerAlnum(text[0]))
            return false;
        for (var i = 1; i < text.Length; i++)
        {
            if (!IsLowerAlnum(text[i]) && text[i] is not ('.' or '_' or '/' or '-'))
                return false;
        }
        return true;
    }

    public static bool IsProtoIdentifier(string text)
    {
        if (text.Length is < 1 or > 128 || !IsWordChar(text[0]) || text[0] == '_')
            return false;
        for (var i = 1; i < text.Length; i++)
        {
            if (!IsWordChar(text[i]) && text[i] != '-')
                return false;
        }
        return true;
    }

    public static bool TryPlaceholder(string text, int start, out int end, out string name)
    {
        end = start;
        name = string.Empty;
        if (start >= text.Length || text[start] != '{')
            return false;
        var at = start + 1;
        while (at < text.Length && IsWordChar(text[at]))
            at++;
        if (at == start + 1 || at >= text.Length || text[at] != '}')
            return false;
        name = text[(start + 1)..at];
        end = at + 1;
        return true;
    }

    public static bool TryWholePlaceholder(string text, out string name) =>
        TryPlaceholder(text, 0, out var end, out name) && end == text.Length;
}
