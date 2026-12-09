using System.Globalization;
using System.Text.RegularExpressions;

namespace Dg.Phone.Vault;

public static partial class KeyPeriods
{
    public const int PeriodDays = 7;

    [GeneratedRegex(@"^(\d{4})-[Ww](\d{2})\z")]
    private static partial Regex PeriodPattern();

    public static string Of(long at, int offset = 0, TimeZoneInfo? zone = null)
    {
        var local = Local(at, zone);
        var date = DateOnly.FromDateTime(local).AddDays(offset * PeriodDays);
        var thursday = Monday(date).AddDays(3);
        var year = thursday.Year;
        var dayOfYear = thursday.DayNumber - new DateOnly(year, 1, 1).DayNumber;
        var week = (dayOfYear / PeriodDays) + 1;
        return string.Create(CultureInfo.InvariantCulture, $"{year}-w{week:00}");
    }

    public static long? EndOf(string period, TimeZoneInfo? zone = null)
    {
        ArgumentNullException.ThrowIfNull(period);
        if (PeriodPattern().Match(period) is not { Success: true } match)
            return null;
        var year = int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture);
        var week = int.Parse(match.Groups[2].Value, CultureInfo.InvariantCulture);
        if (year < 1)
            return null;
        var monday = Monday(new DateOnly(year, 1, 4)).AddDays(week * PeriodDays);
        var midnight = monday.ToDateTime(TimeOnly.MinValue, DateTimeKind.Unspecified);
        var offset = (zone ?? TimeZoneInfo.Local).GetUtcOffset(midnight);
        return new DateTimeOffset(midnight, offset).ToUnixTimeSeconds();
    }

    public static string LocalMinute(long at, TimeZoneInfo? zone = null) =>
        Local(at, zone).ToString("yyyyMMddHHmm", CultureInfo.InvariantCulture);

    private static DateTime Local(long at, TimeZoneInfo? zone) =>
        TimeZoneInfo.ConvertTime(DateTimeOffset.FromUnixTimeSeconds(at), zone ?? TimeZoneInfo.Local).DateTime;

    private static DateOnly Monday(DateOnly date) =>
        date.AddDays(-(((int)date.DayOfWeek + 6) % 7));
}
