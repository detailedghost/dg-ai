namespace Dg.Daemon.Jobs.Cron;

internal readonly record struct LocalFields(long Year, long Month, long Day, long Hour, long Minute, long Second);

internal enum ResolutionKind
{
    Single,
    Ambiguous,
    Gap,
}

internal readonly record struct Resolution(ResolutionKind Kind, long First, long Second);

/// <summary>The local-time arithmetic croner runs through JS Date getters, with the zone as the process zone.</summary>
internal sealed class ZoneClock(TimeZoneInfo zone)
{
    public const long Day = 86_400_000;
    private const long Probe = 3 * 3_600_000;
    private static readonly long MinMs = DateTimeOffset.MinValue.ToUnixTimeMilliseconds();
    private static readonly long MaxMs = DateTimeOffset.MaxValue.ToUnixTimeMilliseconds();

    public LocalFields Fields(long instant) => UtcFields(instant + OffsetMs(instant));

    public static LocalFields UtcFields(long instant)
    {
        var days = FloorDiv(instant, Day);
        var inDay = instant - (days * Day);
        var (year, month, day) = CivilFromDays(days);
        return new(year, month, day, inDay / 3_600_000, inDay / 60_000 % 60, inDay / 1000 % 60);
    }

    public static long Utc(LocalFields fields) =>
        MakeUtc(fields.Year, fields.Month - 1, fields.Day, fields.Hour, fields.Minute, fields.Second);

    public static long MakeUtc(long year, long month0, long day, long hour, long minute, long second)
    {
        var y = year + FloorDiv(month0, 12);
        var m = month0 - (FloorDiv(month0, 12) * 12);
        var days = DaysFromCivil(y, m + 1, 1) + day - 1;
        return (days * Day) + (((hour * 60) + minute) * 60 + second) * 1000;
    }

    public static long Weekday(long year, long month0, long day) => Mod(FloorDiv(MakeUtc(year, month0, day, 0, 0, 0), Day) + 4, 7);

    public static long DaysInFebruary(long year) => (Mod(year, 4) == 0 && Mod(year, 100) != 0) || Mod(year, 400) == 0 ? 29 : 28;

    public long Offset(long instant) => Utc(Fields(instant)) - (instant - Mod(instant, 1000));

    public Resolution Resolve(LocalFields local)
    {
        var e = Utc(local);
        var n = e - Offset(e);
        var r = Fields(n);
        if (r == local)
        {
            var i = Utc(r) - n;
            var o = n - (Offset(n - Probe) - i);
            if (o < n && Fields(o) == local)
                return new(ResolutionKind.Ambiguous, o, n);
            var u = n + (i - Offset(n + Probe));
            return u > n && Fields(u) == local ? new(ResolutionKind.Ambiguous, n, u) : new(ResolutionKind.Single, n, n);
        }
        var a = e - (Utc(r) - n);
        return Fields(a) == local ? new(ResolutionKind.Single, a, a) : new(ResolutionKind.Gap, Math.Min(n, a), Math.Max(n, a));
    }

    public long Transition(long from, long to)
    {
        var offset = Offset(from);
        while (to - from > 1000)
        {
            var middle = from + (FloorDiv(to - from, 2000) * 1000);
            if (Offset(middle) == offset)
                from = middle;
            else
                to = middle;
        }
        return to;
    }

    public static long FloorDiv(long value, long divisor) => (value - Mod(value, divisor)) / divisor;

    public static long Mod(long value, long divisor) => ((value % divisor) + divisor) % divisor;

    private long OffsetMs(long instant) =>
        (long)zone.GetUtcOffset(DateTimeOffset.FromUnixTimeMilliseconds(Math.Clamp(instant, MinMs, MaxMs))).TotalMilliseconds;

    private static long DaysFromCivil(long year, long month, long day)
    {
        var y = month <= 2 ? year - 1 : year;
        var era = FloorDiv(y, 400);
        var yoe = y - (era * 400);
        var mp = month > 2 ? month - 3 : month + 9;
        var doy = ((153 * mp) + 2) / 5 + day - 1;
        var doe = (yoe * 365) + (yoe / 4) - (yoe / 100) + doy;
        return (era * 146_097) + doe - 719_468;
    }

    private static (long Year, long Month, long Day) CivilFromDays(long days)
    {
        var z = days + 719_468;
        var era = FloorDiv(z, 146_097);
        var doe = z - (era * 146_097);
        var yoe = (doe - (doe / 1460) + (doe / 36_524) - (doe / 146_096)) / 365;
        var doy = doe - ((365 * yoe) + (yoe / 4) - (yoe / 100));
        var mp = ((5 * doy) + 2) / 153;
        var day = doy - (((153 * mp) + 2) / 5) + 1;
        var month = mp < 10 ? mp + 3 : mp - 9;
        return ((yoe + (era * 400)) + (month <= 2 ? 1 : 0), month, day);
    }
}
