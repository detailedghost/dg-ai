using System.Globalization;
using Dg.Core.Daemon;
using Dg.Daemon.Jobs.Cron;

namespace Dg.Daemon.Jobs;

/// <summary>firstRun, nextAfter and intervalOf of jobs/runner.ts.</summary>
public static class JobSchedule
{
    public static double? IntervalOf(JobEntry entry)
    {
        ArgumentNullException.ThrowIfNull(entry);
        return entry.Every is { } every && JobIntervals.TryParseEvery(every, "every", out var ms, out _) ? ms : null;
    }

    public static DateTimeOffset FirstRun(JobEntry entry, DateTimeOffset now, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(entry);
        return entry.Schedule is { } schedule ? CronSchedule.NextCronRun(schedule, now, zone) : now;
    }

    public static DateTimeOffset NextAfter(JobEntry entry, DateTimeOffset from, TimeZoneInfo zone)
    {
        ArgumentNullException.ThrowIfNull(entry);
        if (entry.Schedule is { } schedule)
            return CronSchedule.NextCronRun(schedule, from, zone);
        var ms = Math.Truncate(from.ToUnixTimeMilliseconds() + (IntervalOf(entry) ?? 0));
        return DateTimeOffset.FromUnixTimeMilliseconds((long)ms);
    }

    public static string Iso(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture);

    /// <summary>formatDurationMs of chat-format.ts: whole seconds as 30s, 5m or 1h, anything finer in milliseconds.</summary>
    public static string FormatDurationMs(double durationMs)
    {
        if (durationMs < 1000 || durationMs % 1000 != 0)
            return $"{Http.JsNumberText.Of(durationMs)}ms";
        if (durationMs % 3_600_000 == 0)
            return $"{Http.JsNumberText.Of(durationMs / 3_600_000)}h";
        if (durationMs % 60_000 == 0)
            return $"{Http.JsNumberText.Of(durationMs / 60_000)}m";
        return $"{Http.JsNumberText.Of(Math.Max(1, Math.Round(durationMs / 1000, MidpointRounding.AwayFromZero)))}s";
    }
}
