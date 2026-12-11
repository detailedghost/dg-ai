namespace Dg.Daemon.Wire;

internal static class JsDates
{
    private const long MaxTime = 8_640_000_000_000_000;

    public static bool IsIsoParsable(string text)
    {
        var at = 0;
        var negative = false;
        int year;
        if (text.Length > 0 && text[0] is '+' or '-')
        {
            negative = text[0] == '-';
            at = 1;
            if (!TryNumber(text, ref at, 6, out year) || (negative && year == 0))
                return false;
        }
        else if (!TryNumber(text, ref at, 4, out year))
            return false;
        if (negative)
            year = -year;
        var month = 1;
        var day = 1;
        if (at < text.Length && !(Take(text, ref at, '-') && TryNumber(text, ref at, 2, out month) && month is >= 1 and <= 12))
            return false;
        if (at < text.Length && !(Take(text, ref at, '-') && TryNumber(text, ref at, 2, out day) && day is >= 1 and <= 31))
            return false;
        long time = (DaysFromCivil(year, month, 1) + day - 1) * 86_400_000L;
        if (at == text.Length)
            return Math.Abs(time) <= MaxTime;
        if (!Take(text, ref at, 'T') || !TryNumber(text, ref at, 2, out var hour) || hour > 24)
            return false;
        if (!Take(text, ref at, ':') || !TryNumber(text, ref at, 2, out var minute) || minute > 59)
            return false;
        var second = 0;
        var millis = 0;
        var fractionNonZero = false;
        if (Take(text, ref at, ':'))
        {
            if (!TryNumber(text, ref at, 2, out second) || second > 59)
                return false;
            if (Take(text, ref at, '.'))
            {
                var start = at;
                var scale = 100;
                while (at < text.Length && WireScan.IsDigit(text[at]))
                {
                    millis += (text[at] - '0') * scale;
                    fractionNonZero |= text[at] != '0';
                    scale /= 10;
                    at++;
                }
                if (at == start)
                    return false;
            }
        }
        if (hour == 24 && (minute != 0 || second != 0 || fractionNonZero))
            return false;
        time += (((hour * 60L) + minute) * 60 + second) * 1000 + millis;
        if (at < text.Length && !Take(text, ref at, 'Z'))
        {
            if (text[at] is not ('+' or '-'))
                return false;
            var sign = text[at] == '+' ? 1 : -1;
            at++;
            if (!TryNumber(text, ref at, 2, out var offsetHour) || offsetHour > 23)
                return false;
            Take(text, ref at, ':');
            if (!TryNumber(text, ref at, 2, out var offsetMinute) || offsetMinute > 59)
                return false;
            time -= sign * (((offsetHour * 60L) + offsetMinute) * 60_000);
        }
        return at == text.Length && Math.Abs(time) <= MaxTime;
    }

    private static long DaysFromCivil(long year, int month, int day)
    {
        var y = month <= 2 ? year - 1 : year;
        var era = (y >= 0 ? y : y - 399) / 400;
        var yearOfEra = y - (era * 400);
        var dayOfYear = ((153 * (month > 2 ? month - 3 : month + 9)) + 2) / 5 + day - 1;
        var dayOfEra = (yearOfEra * 365) + (yearOfEra / 4) - (yearOfEra / 100) + dayOfYear;
        return (era * 146_097) + dayOfEra - 719_468;
    }

    private static bool Take(string text, ref int at, char expected)
    {
        if (at >= text.Length || text[at] != expected)
            return false;
        at++;
        return true;
    }

    private static bool TryNumber(string text, ref int at, int digits, out int value)
    {
        value = 0;
        if (at + digits > text.Length)
            return false;
        for (var i = 0; i < digits; i++)
        {
            var c = text[at + i];
            if (!WireScan.IsDigit(c))
                return false;
            value = (value * 10) + (c - '0');
        }
        at += digits;
        return true;
    }
}
