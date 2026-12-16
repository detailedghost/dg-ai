namespace Dg.Daemon.Jobs.Cron;

/// <summary>The one-time run that croner makes from an expression holding a colon, for the ISO 8601 date-time form.</summary>
internal static class CronOnce
{
    private const long MaxTime = 8_640_000_000_000_000;

    public static long Parse(string text, ZoneClock clock)
    {
        if (!TryParse(text, out var local, out var millis, out var offsetMs, out var lowerZ))
            throw new CronException("Invalid ISO8601 passed to timezone parser.");
        var instant = (offsetMs, lowerZ) switch
        {
            (_, true) => clock.Resolve(clock.Fields(ZoneClock.Utc(local) + millis)).First + millis,
            ({ } offset, _) => ZoneClock.Utc(local) + millis - offset,
            _ => Resolve(clock, local) + millis,
        };
        return Math.Abs(instant) <= MaxTime ? instant : throw new CronException("Invalid ISO8601 passed to timezone parser.");
    }

    public static long? Next(long once, long from) => from - once >= 0 ? null : once;

    private static long Resolve(ZoneClock clock, LocalFields local)
    {
        var resolution = clock.Resolve(local);
        return resolution.Kind == ResolutionKind.Gap ? resolution.Second : resolution.First;
    }

    private static bool TryParse(string text, out LocalFields local, out long millis, out long? offsetMs, out bool lowerZ)
    {
        local = default;
        millis = 0;
        offsetMs = null;
        lowerZ = false;
        var at = 0;
        if (!Digits(text, ref at, 4, out var year) || !Take(text, ref at, '-') || !Digits(text, ref at, 2, out var month)
            || !Take(text, ref at, '-') || !Digits(text, ref at, 2, out var day))
            return false;
        var spaced = Spaces(text, ref at);
        if (!spaced && !Take(text, ref at, 'T') && !Take(text, ref at, 't'))
            return false;
        if (!Digits(text, ref at, 2, out var hour) || !Take(text, ref at, ':') || !Digits(text, ref at, 2, out var minute))
            return false;
        var second = 0L;
        var fraction = false;
        if (Take(text, ref at, ':'))
        {
            if (!Digits(text, ref at, 2, out second))
                return false;
            if (Take(text, ref at, '.'))
            {
                var start = at;
                var scale = 100L;
                while (at < text.Length && char.IsAsciiDigit(text[at]))
                {
                    fraction |= text[at] != '0';
                    millis += (text[at] - '0') * scale;
                    scale /= 10;
                    at++;
                }
                if (at == start)
                    return false;
            }
        }
        if (month is < 1 or > 12 || day is < 1 or > 31 || hour > 24 || minute > 59 || second > 59)
            return false;
        if (hour == 24 && (minute != 0 || second != 0 || fraction))
            return false;
        if (spaced)
            Spaces(text, ref at);
        if (at < text.Length)
        {
            if (Take(text, ref at, 'Z'))
                offsetMs = 0;
            else if (Take(text, ref at, 'z'))
                lowerZ = true;
            else if (text[at] is '+' or '-')
            {
                var sign = text[at] == '+' ? 1 : -1;
                at++;
                if (!Digits(text, ref at, 2, out var offsetHour))
                    return false;
                Take(text, ref at, ':');
                if (!Digits(text, ref at, 2, out var offsetMinute) || offsetHour > 23 || offsetMinute > 59)
                    return false;
                offsetMs = sign * ((offsetHour * 60) + offsetMinute) * 60_000;
            }
            if (at != text.Length)
                return false;
        }
        local = ZoneClock.UtcFields(ZoneClock.MakeUtc(year, month - 1, day, hour, minute, second));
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
            if (!char.IsAsciiDigit(c))
                return false;
            value = (value * 10) + (c - '0');
        }
        at += count;
        return true;
    }

    private static bool Spaces(string text, ref int at)
    {
        var start = at;
        while (at < text.Length && text[at] == ' ')
            at++;
        return at > start;
    }

    private static bool Take(string text, ref int at, char expected)
    {
        if (at >= text.Length || text[at] != expected)
            return false;
        at++;
        return true;
    }
}
