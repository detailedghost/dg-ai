using System.Globalization;

namespace Dg.Phone.Receive;

internal static class JsNumber
{
    public static bool IsBlank(string value) => Trim(value).Length == 0;

    public static string Trim(string value)
    {
        var start = 0;
        var end = value.Length;
        while (start < end && IsSpace(value[start]))
            start++;
        while (end > start && IsSpace(value[end - 1]))
            end--;
        return value[start..end];
    }

    public static double Parse(string value)
    {
        var text = Trim(value);
        if (text.Length == 0)
            return 0;
        if (text.Length > 2 && text[0] == '0' && RadixOf(text[1]) is { } radix)
            return ParseRadix(text.AsSpan(2), radix);
        return IsDecimalLiteral(text)
            ? double.Parse(text, NumberStyles.Float, CultureInfo.InvariantCulture)
            : double.NaN;
    }

    private static bool IsSpace(char c)
    {
        int code = c;
        return c is '\t' or '\n' or '\v' or '\f' or '\r' or ' '
            || code is 0xA0 or 0x1680 or 0x2028 or 0x2029 or 0x202F or 0x205F or 0x3000 or 0xFEFF
            || code is >= 0x2000 and <= 0x200A;
    }

    private static int? RadixOf(char marker) =>
        marker switch
        {
            'x' or 'X' => 16,
            'o' or 'O' => 8,
            'b' or 'B' => 2,
            _ => null,
        };

    private static double ParseRadix(ReadOnlySpan<char> digits, int radix)
    {
        var result = 0d;
        foreach (var c in digits)
        {
            var digit = c switch
            {
                >= '0' and <= '9' => c - '0',
                >= 'a' and <= 'f' => c - 'a' + 10,
                >= 'A' and <= 'F' => c - 'A' + 10,
                _ => int.MaxValue,
            };
            if (digit >= radix)
                return double.NaN;
            result = result * radix + digit;
        }
        return result;
    }

    private static bool IsDecimalLiteral(string text)
    {
        var at = 0;
        if (text[at] is '+' or '-')
            at++;
        if (at >= text.Length)
            return false;
        if (string.CompareOrdinal(text, at, "Infinity", 0, 8) == 0 && text.Length == at + 8)
            return true;
        var whole = Digits(text, ref at);
        var fraction = 0;
        if (at < text.Length && text[at] == '.')
        {
            at++;
            fraction = Digits(text, ref at);
        }
        if (whole + fraction == 0)
            return false;
        if (at < text.Length && text[at] is 'e' or 'E')
        {
            at++;
            if (at < text.Length && text[at] is '+' or '-')
                at++;
            if (Digits(text, ref at) == 0)
                return false;
        }
        return at == text.Length;
    }

    private static int Digits(string text, ref int at)
    {
        var start = at;
        while (at < text.Length && text[at] is >= '0' and <= '9')
            at++;
        return at - start;
    }
}
