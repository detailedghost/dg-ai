using System.Globalization;
using Dg.Core.Json;

namespace Dg.Core.Daemon;

public static class JobIntervals
{
    public static bool TryParseEvery(string raw, string flag, out double milliseconds, out string? error)
    {
        ArgumentNullException.ThrowIfNull(raw);
        ArgumentNullException.ThrowIfNull(flag);
        milliseconds = 0;
        var text = JsWhiteSpace.Trim(raw);
        if (!TrySplit(text, out var digits, out var unit))
        {
            error = $"{flag}: expected a count and a unit of s, m or h (for example 15m), got \"{raw}\"";
            return false;
        }
        var count = double.Parse(digits, NumberStyles.None, CultureInfo.InvariantCulture);
        if (count <= 0)
        {
            error = $"{flag}: interval must be greater than zero, got \"{raw}\"";
            return false;
        }
        milliseconds = count * unit;
        error = null;
        return true;
    }

    public static bool TryDuration(string value, string flag, string prefix, out double milliseconds, out string? error)
    {
        ArgumentNullException.ThrowIfNull(prefix);
        if (TryParseEvery(value, flag, out milliseconds, out error))
            return true;
        error = $"{prefix}: {error}";
        return false;
    }

    private static bool TrySplit(string text, out ReadOnlySpan<char> digits, out double unit)
    {
        digits = default;
        unit = text.Length == 0 ? 0 : text[^1] switch
        {
            's' => 1_000,
            'm' => 60_000,
            'h' => 3_600_000,
            _ => 0,
        };
        if (unit == 0 || text.Length < 2)
            return false;
        digits = text.AsSpan(0, text.Length - 1);
        foreach (var c in digits)
        {
            if (c is < '0' or > '9')
                return false;
        }
        return true;
    }
}
