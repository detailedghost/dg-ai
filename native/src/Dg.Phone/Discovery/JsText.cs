namespace Dg.Phone.Discovery;

internal static class JsText
{
    public static bool IsSpace(char c) =>
        c is >= '\t' and <= '\r'
            or ' '
            or '\u00a0'
            or '\u1680'
            or >= '\u2000' and <= '\u200a'
            or '\u2028'
            or '\u2029'
            or '\u202f'
            or '\u205f'
            or '\u3000'
            or '\ufeff';

    public static bool IsBlank(ReadOnlySpan<char> value)
    {
        foreach (var c in value)
        {
            if (!IsSpace(c))
                return false;
        }
        return true;
    }

    public static string Trim(string value)
    {
        var start = 0;
        var end = value.Length;
        while (start < end && IsSpace(value[start]))
            start++;
        while (end > start && IsSpace(value[end - 1]))
            end--;
        return start == 0 && end == value.Length ? value : value[start..end];
    }

    public static string? TrimmedOrNull(string? value)
    {
        if (value is null)
            return null;
        var text = Trim(value);
        return text.Length == 0 ? null : text;
    }

    public static string Lower(string value)
    {
        var needs = false;
        foreach (var c in value)
        {
            if (c != char.ToLowerInvariant(c) || c == '\u0130')
            {
                needs = true;
                break;
            }
        }
        if (!needs)
            return value;
        var builder = new System.Text.StringBuilder(value.Length + 1);
        foreach (var c in value)
        {
            if (c == '\u0130')
                builder.Append("i\u0307");
            else
                builder.Append(char.ToLowerInvariant(c));
        }
        return builder.ToString();
    }

    public static int WordCount(string text)
    {
        var count = 0;
        var inWord = false;
        foreach (var c in text)
        {
            if (IsSpace(c))
            {
                inWord = false;
            }
            else if (!inWord)
            {
                inWord = true;
                count++;
            }
        }
        return count;
    }
}
