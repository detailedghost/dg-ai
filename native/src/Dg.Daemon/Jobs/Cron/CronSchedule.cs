using System.Globalization;

namespace Dg.Daemon.Jobs.Cron;

/// <summary>The nextCronRun of jobs/cron.ts over a hand port of croner 11.0.1, with the zone as a parameter.</summary>
public static class CronSchedule
{
    public static DateTimeOffset NextCronRun(string expr, DateTimeOffset from, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(expr);
        ArgumentNullException.ThrowIfNull(zone);
        var clock = new ZoneClock(zone);
        var fromMs = from.ToUnixTimeMilliseconds();
        long? next;
        try
        {
            next = expr.IndexOf(':', StringComparison.Ordinal) > 0
                ? CronOnce.Next(CronOnce.Parse(expr, clock), fromMs)
                : Next(CronPattern.Parse(expr), clock, fromMs);
        }
        catch (CronException error)
        {
            throw new CronException($"invalid cron expression \"{expr}\": {error.Message}");
        }
        return next is { } run
            ? DateTimeOffset.FromUnixTimeMilliseconds(run)
            : throw new CronException($"cron expression \"{expr}\" has no run after {IsoText(fromMs)}");
    }

    private static long? Next(CronPattern pattern, ZoneClock clock, long from)
    {
        var first = Walk(pattern, clock, CronCursor.At(from, clock), from, checkStart: false);
        if (pattern.IsFixedTime || !IsEarlierOfAmbiguous(clock, from))
            return first;
        var second = from - ZoneClock.Mod(from, 1000);
        var transition = clock.Transition(second, second + ZoneClock.Day);
        if (first is { } early && transition - early > 0)
            return first;
        var after = Walk(pattern, clock, CronCursor.At(transition, clock), transition - 1, checkStart: true);
        if (first is null || after is null)
            return first ?? after;
        return first.Value - after.Value > 0 ? after : first;
    }

    private static bool IsEarlierOfAmbiguous(ZoneClock clock, long instant)
    {
        var resolution = clock.Resolve(clock.Fields(instant));
        return resolution.Kind == ResolutionKind.Ambiguous && instant < resolution.Second;
    }

    private static long? Walk(CronPattern pattern, ZoneClock clock, CronCursor start, long after, bool checkStart)
    {
        var cursor = start.Copy();
        if (!checkStart || !cursor.Match(pattern))
        {
            if (!cursor.Increment(pattern))
                return null;
        }
        while (true)
        {
            if (RunAt(pattern, clock, cursor, after) is { } run)
                return run;
            if (!cursor.Increment(pattern))
                return null;
        }
    }

    private static long? RunAt(CronPattern pattern, ZoneClock clock, CronCursor cursor, long after)
    {
        var local = cursor.Fields;
        var resolution = clock.Resolve(local);
        switch (resolution.Kind)
        {
            case ResolutionKind.Single:
                return resolution.First > after ? resolution.First : null;
            case ResolutionKind.Ambiguous:
                if (resolution.First > after)
                    return resolution.First;
                return !pattern.IsFixedTime && resolution.Second > after ? resolution.Second : null;
            default:
                if (!pattern.IsFixedTime)
                    return null;
                var transition = clock.Transition(resolution.First, resolution.Second);
                var landed = clock.Fields(transition);
                return landed.Year == local.Year && landed.Month == local.Month && landed.Day == local.Day && transition > after ? transition : null;
        }
    }

    internal static string IsoText(long instant)
    {
        var fields = ZoneClock.UtcFields(instant);
        var millis = ZoneClock.Mod(instant, 1000);
        var year = fields.Year is >= 0 and <= 9999
            ? fields.Year.ToString("D4", CultureInfo.InvariantCulture)
            : (fields.Year < 0 ? "-" : "+") + Math.Abs(fields.Year).ToString("D6", CultureInfo.InvariantCulture);
        return string.Create(
            CultureInfo.InvariantCulture,
            $"{year}-{fields.Month:D2}-{fields.Day:D2}T{fields.Hour:D2}:{fields.Minute:D2}:{fields.Second:D2}.{millis:D3}Z"
        );
    }
}
