using System.Text;
using Dg.Core.Json;

namespace Dg.Daemon.Wire;

internal static class PwExtScan
{
    private const double MaxSafeInteger = 9_007_199_254_740_991;

    public static bool IsSafeInteger(JsValue? value) => value is { Kind: JsKind.Number } && IsSafeInteger(value.AsNumber());

    public static bool IsSafeInteger(double number) => double.IsFinite(number) && Math.Floor(number) == number && Math.Abs(number) <= MaxSafeInteger;

    public static bool IsFiniteNumber(JsValue? value) => value is { Kind: JsKind.Number } && double.IsFinite(value.AsNumber());

    public static bool IsString(JsValue? value) => value is { Kind: JsKind.String };

    public static bool IsTrue(JsValue? value) => value is { Kind: JsKind.Boolean } && value.AsBoolean();

    public static bool IsText(JsValue? value, string text) => value is { Kind: JsKind.String } && value.AsString() == text;

    public static int Utf8Bytes(string text) => Encoding.UTF8.GetByteCount(text);

    public static bool IsHeaderToken(string text)
    {
        if (text.Length is < 1 or > 128)
            return false;
        foreach (var c in text)
        {
            if (!char.IsAsciiLetterOrDigit(c) && c is not ('!' or '#' or '$' or '%' or '&' or '\'' or '*' or '+' or '.' or '^' or '_' or '`' or '|' or '~' or '-'))
                return false;
        }
        return true;
    }

    public static bool IsJsonPath(string text)
    {
        if (text.Length == 0)
            return false;
        var segment = 0;
        foreach (var c in text)
        {
            if (c == '.')
            {
                if (segment == 0)
                    return false;
                segment = 0;
            }
            else if (char.IsAsciiLetterOrDigit(c) || c is '_' or '$' or '-')
                segment++;
            else
                return false;
        }
        return segment > 0;
    }

    public static bool IsMethod(string text)
    {
        if (text.Length is < 1 or > 16)
            return false;
        foreach (var c in text)
        {
            if (!char.IsAsciiLetterUpper(c))
                return false;
        }
        return true;
    }

    public static bool IsMime(string text)
    {
        var slash = text.IndexOf('/');
        return slash > 0 && IsMimePart(text.AsSpan(0, slash)) && IsMimePart(text.AsSpan(slash + 1));
    }

    private static bool IsMimePart(ReadOnlySpan<char> part)
    {
        if (part.Length is < 1 or > 64 || !char.IsAsciiLetterOrDigit(part[0]))
            return false;
        foreach (var c in part[1..])
        {
            if (!char.IsAsciiLetterOrDigit(c) && c is not ('!' or '#' or '$' or '&' or '^' or '_' or '.' or '+' or '-'))
                return false;
        }
        return true;
    }

    public static bool IsAssetId(string text)
    {
        if (text.Length != 36)
            return false;
        for (var i = 0; i < text.Length; i++)
        {
            var c = text[i];
            if (i is 8 or 13 or 18 or 23)
            {
                if (c != '-')
                    return false;
            }
            else if (!char.IsAsciiDigit(c) && c is not (>= 'a' and <= 'f'))
                return false;
        }
        return true;
    }

    public static bool IsImageDataUrl(string text)
    {
        const string jpeg = "data:image/jpeg;base64,";
        const string png = "data:image/png;base64,";
        var start = text.StartsWith(jpeg, StringComparison.Ordinal) ? jpeg.Length
            : text.StartsWith(png, StringComparison.Ordinal) ? png.Length
            : -1;
        if (start < 0)
            return false;
        var at = start;
        while (at < text.Length && (char.IsAsciiLetterOrDigit(text[at]) || text[at] is '+' or '/'))
            at++;
        if (at == start)
            return false;
        while (at < text.Length && text[at] == '=')
            at++;
        return at == text.Length;
    }

    public static string CollapseWhiteSpace(string text)
    {
        var builder = new StringBuilder(text.Length);
        var inRun = false;
        foreach (var c in text)
        {
            if (JsWhiteSpace.Is(c))
            {
                if (!inRun)
                    builder.Append(' ');
                inRun = true;
            }
            else
            {
                builder.Append(c);
                inRun = false;
            }
        }
        return builder.ToString();
    }

    public static bool TryPropertyKey(JsValue? value, out string key)
    {
        if (value is { Kind: JsKind.String })
        {
            key = value.AsString();
            return true;
        }
        return JsText.TryToJsString(value, out key);
    }
}
