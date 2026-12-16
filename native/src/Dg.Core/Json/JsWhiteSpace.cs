namespace Dg.Core.Json;

public static class JsWhiteSpace
{
    public static bool Is(char c) =>
        c
            is '\t'
                or '\n'
                or '\v'
                or '\f'
                or '\r'
                or ' '
                or '\u00a0'
                or '\u1680'
                or (>= '\u2000' and <= '\u200a')
                or '\u2028'
                or '\u2029'
                or '\u202f'
                or '\u205f'
                or '\u3000'
                or '\ufeff';

    public static string Trim(string text)
    {
        var start = 0;
        var end = text.Length;
        while (start < end && Is(text[start]))
            start++;
        while (end > start && Is(text[end - 1]))
            end--;
        return start == 0 && end == text.Length ? text : text[start..end];
    }
}
