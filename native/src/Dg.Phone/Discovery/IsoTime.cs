namespace Dg.Phone.Discovery;

internal static class IsoTime
{
    public static long? ParseMilliseconds(string text, TimeZoneInfo local)
    {
        var at = 0;
        if (!Date(text, ref at, out var year, out var month, out var day, out var dateOnly))
            return null;
        long hour = 0;
        long minute = 0;
        long second = 0;
        long millis = 0;
        TimeSpan? offset = null;
        if (!dateOnly)
        {
            if (!Time(text, ref at, out hour, out minute, out second, out millis))
                return null;
            if (!Offset(text, ref at, out offset))
                return null;
        }
        if (at != text.Length)
            return null;
        var days = DaysFromCivil(year, month, 1) + (day - 1);
        var local24 = ((days * 24 + hour) * 60 + minute) * 60 + second;
        var utcSeconds = local24;
        if (offset is { } fixedOffset)
        {
            utcSeconds -= (long)fixedOffset.TotalSeconds;
        }
        else if (!dateOnly)
        {
            utcSeconds -= LocalOffsetSeconds(local24, local);
        }
        return utcSeconds * 1000 + millis;
    }

    private static long LocalOffsetSeconds(long localSeconds, TimeZoneInfo zone)
    {
        try
        {
            var stamp = DateTime.SpecifyKind(
                DateTime.UnixEpoch.AddSeconds(localSeconds),
                DateTimeKind.Unspecified
            );
            return (long)zone.GetUtcOffset(stamp).TotalSeconds;
        }
        catch (ArgumentOutOfRangeException)
        {
            return 0;
        }
    }

    private static bool Date(
        string text,
        ref int at,
        out long year,
        out long month,
        out long day,
        out bool dateOnly
    )
    {
        year = 0;
        month = 1;
        day = 1;
        dateOnly = true;
        var sign = 1;
        var digits = 4;
        if (at < text.Length && text[at] is '+' or '-')
        {
            sign = text[at] == '-' ? -1 : 1;
            at++;
            digits = 6;
        }
        if (!Digits(text, ref at, digits, out year))
            return false;
        year *= sign;
        if (at < text.Length && text[at] == '-')
        {
            at++;
            if (!Digits(text, ref at, 2, out month) || month is < 1 or > 12)
                return false;
            if (at < text.Length && text[at] == '-')
            {
                at++;
                if (!Digits(text, ref at, 2, out day) || day is < 1 or > 31)
                    return false;
            }
        }
        if (at < text.Length && text[at] is 'T' or 't' or ' ')
        {
            at++;
            dateOnly = false;
        }
        return true;
    }

    private static bool Time(
        string text,
        ref int at,
        out long hour,
        out long minute,
        out long second,
        out long millis
    )
    {
        second = 0;
        millis = 0;
        minute = 0;
        if (!Digits(text, ref at, 2, out hour) || hour > 24)
            return false;
        if (at >= text.Length || text[at] != ':')
            return false;
        at++;
        if (!Digits(text, ref at, 2, out minute) || minute > 59)
            return false;
        if (at < text.Length && text[at] == ':')
        {
            at++;
            if (!Digits(text, ref at, 2, out second) || second > 59)
                return false;
            if (at < text.Length && text[at] == '.')
            {
                at++;
                var start = at;
                while (at < text.Length && text[at] is >= '0' and <= '9')
                    at++;
                if (at == start)
                    return false;
                var fraction = text[start..Math.Min(at, start + 3)].PadRight(3, '0');
                millis = long.Parse(fraction, System.Globalization.CultureInfo.InvariantCulture);
            }
        }
        return hour != 24 || minute == 0 && second == 0 && millis == 0;
    }

    private static bool Offset(string text, ref int at, out TimeSpan? offset)
    {
        offset = null;
        if (at >= text.Length)
            return true;
        if (text[at] is 'Z' or 'z')
        {
            at++;
            offset = TimeSpan.Zero;
            return true;
        }
        if (text[at] is not ('+' or '-'))
            return false;
        var sign = text[at] == '-' ? -1 : 1;
        at++;
        if (!Digits(text, ref at, 2, out var hours) || hours > 23)
            return false;
        if (at < text.Length && text[at] == ':')
            at++;
        if (!Digits(text, ref at, 2, out var minutes) || minutes > 59)
            return false;
        offset = TimeSpan.FromSeconds(sign * (hours * 3600 + minutes * 60));
        return true;
    }

    private static bool Digits(string text, ref int at, int count, out long value)
    {
        value = 0;
        if (at + count > text.Length)
            return false;
        for (var i = 0; i < count; i++)
        {
            var c = text[at + i];
            if (c is not (>= '0' and <= '9'))
                return false;
            value = value * 10 + (c - '0');
        }
        at += count;
        return true;
    }

    private static long DaysFromCivil(long year, long month, long day)
    {
        year -= month <= 2 ? 1 : 0;
        var era = (year >= 0 ? year : year - 399) / 400;
        var yoe = year - era * 400;
        var doy = (153 * (month + (month > 2 ? -3 : 9)) + 2) / 5 + day - 1;
        var doe = yoe * 365 + yoe / 4 - yoe / 100 + doy;
        return era * 146097 + doe - 719468;
    }
}
