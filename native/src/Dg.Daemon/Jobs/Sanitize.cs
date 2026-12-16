using System.Globalization;
using System.Text;

namespace Dg.Daemon.Jobs;

/// <summary>The sanitize of jobs/sanitize.ts: control, bidi, invisible and tag code points become \u{hex}.</summary>
public static class Sanitize
{
    private static readonly (int From, int To)[] UnsafeRanges =
    [
        (0x0000, 0x001f), (0x007f, 0x009f), (0x061c, 0x061c), (0x180e, 0x180e), (0x200b, 0x200f), (0x2028, 0x2029),
        (0x202a, 0x202e), (0x2060, 0x2064), (0x2066, 0x2069), (0xfeff, 0xfeff), (0xfff9, 0xfffb), (0xe0000, 0xe007f),
    ];

    public static string Apply(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        StringBuilder? builder = null;
        for (var i = 0; i < text.Length; i++)
        {
            var width = 1;
            int code = text[i];
            if (char.IsHighSurrogate(text[i]) && i + 1 < text.Length && char.IsLowSurrogate(text[i + 1]))
            {
                code = char.ConvertToUtf32(text[i], text[i + 1]);
                width = 2;
            }
            if (IsUnsafe(code))
            {
                builder ??= new StringBuilder(text, 0, i, text.Length + 16);
                builder.Append("\\u{").Append(code.ToString("x", CultureInfo.InvariantCulture)).Append('}');
            }
            else
                builder?.Append(text, i, width);
            i += width - 1;
        }
        return builder?.ToString() ?? text;
    }

    private static bool IsUnsafe(int code)
    {
        foreach (var (from, to) in UnsafeRanges)
        {
            if (code >= from && code <= to)
                return true;
        }
        return false;
    }
}
