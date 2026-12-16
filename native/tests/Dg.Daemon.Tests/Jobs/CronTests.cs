using System.Globalization;
using Dg.Daemon.Jobs.Cron;

namespace Dg.Daemon.Tests.Jobs;

public sealed class CronTests
{
    private static readonly DateTimeOffset Start = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static readonly string[] RequiredTags =
    [
        "dst-gap", "dst-overlap", "from-on-run", "month-end", "feb-29", "dom-and-dow", "L", "#", "W", "?", "step", "range", "list",
        "six-field", "@yearly", "@annually", "@monthly", "@weekly", "@daily", "@hourly", "@midnight", "rejected", "no-run",
    ];

    private static readonly string[] RequiredReasons =
    [
        "CronPattern: invalid configuration format ('')",
        "CronPattern: Invalid value for minute: 61",
        "CronPattern: Invalid value for dayOfWeek: 8",
        "CronPattern: Invalid value for month: 12",
        "CronPattern: From value is larger than to value: '5-1'",
        "CronPattern: Syntax error, illegal stepping: 0",
        "CronPattern: nth weekday out of range, should be 1-5 or L. Value: 6, Type: string",
        "CronPattern: Syntax error, L has to be a value of its own in day-of-month ('L2').",
        "CronPattern: @reboot is not supported in this environment. This is an event-based trigger that requires system startup detection.",
    ];

    private static DateTimeOffset Utc(string iso) =>
        DateTimeOffset.Parse(iso, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);

    public static TheoryData<string> FixtureRowNames
    {
        get
        {
            var data = new TheoryData<string>();
            foreach (var row in JobFixtures.CronRows())
                data.Add(row.Text("name"));
            return data;
        }
    }

    [Theory]
    [MemberData(nameof(FixtureRowNames))]
    public void NextCronRun_FixtureRow_GivesTheCronerResult(string rowName)
    {
        var row = JobFixtures.CronRows().Single(candidate => candidate.Text("name") == rowName);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(row.Text("tz"));
        var from = Utc(row.Text("from"));
        var expect = row.At("expect");

        if (expect.Flag("ok"))
        {
            Assert.Equal(Utc(expect.Text("next")), CronSchedule.NextCronRun(row.Text("expr"), from, zone));
            return;
        }
        var failure = Assert.Throws<CronException>(() => CronSchedule.NextCronRun(row.Text("expr"), from, zone));
        Assert.Equal(expect.Text("error"), failure.Message);
    }

    [Fact]
    public void Fixtures_CoverEveryRequiredShapeAndCronerReason()
    {
        var rows = JobFixtures.CronRows();
        var tags = rows.SelectMany(row => row.List("tags")).Select(tag => tag.AsString()).ToHashSet();
        var errors = rows.Where(row => !row.At("expect").Flag("ok")).Select(row => row.At("expect").Text("error")).ToList();

        Assert.DoesNotContain(RequiredTags, tag => !tags.Contains(tag));
        Assert.DoesNotContain(RequiredReasons, reason => !errors.Any(error => error.Contains(reason, StringComparison.Ordinal)));
        Assert.Contains(rows, row => row.Text("tz") == "America/New_York");
    }

    [Fact]
    public void Fixtures_AreFixedWholeSecondUtcInstants()
    {
        Assert.All(JobFixtures.CronRows(), row =>
        {
            Assert.EndsWith("Z", row.Text("from"));
            Assert.Equal(row.Text("name") == "from-with-millis" ? 900 : 0, Utc(row.Text("from")).Millisecond);
        });
    }

    [Theory]
    [InlineData("", "CronPattern: invalid configuration format (''), exactly five, six, or seven space separated parts are required.")]
    [InlineData("* * *", "CronPattern: invalid configuration format ('* * *'), exactly five, six, or seven space separated parts are required.")]
    [InlineData("61 * * * *", "CronPattern: Invalid value for minute: 61")]
    [InlineData("* * * * 8", "CronPattern: Invalid value for dayOfWeek: 8")]
    [InlineData("0 0 1 13 *", "CronPattern: Invalid value for month: 12")]
    [InlineData("5-1 * * * *", "CronPattern: From value is larger than to value: '5-1'")]
    [InlineData("*/0 * * * *", "CronPattern: Syntax error, illegal stepping: 0")]
    [InlineData("0 0 * * 5#6", "CronPattern: nth weekday out of range, should be 1-5 or L. Value: 6, Type: string")]
    [InlineData("0 0 L2 * *", "CronPattern: Syntax error, L has to be a value of its own in day-of-month ('L2').")]
    [InlineData("@reboot", "CronPattern: @reboot is not supported in this environment. This is an event-based trigger that requires system startup detection.")]
    public void NextCronRun_InvalidExpression_GivesTheInvalidTextWithTheCronerReason(string expr, string reason)
    {
        var failure = Assert.Throws<CronException>(() => CronSchedule.NextCronRun(expr, Start, TimeZoneInfo.Utc));

        Assert.Equal($"invalid cron expression \"{expr}\": {reason}", failure.Message);
    }

    [Theory]
    [InlineData("0 0 30 2 *")]
    [InlineData("0 0 31 2 *")]
    public void NextCronRun_ExpressionThatNeverFires_GivesTheNoRunTextWithTheIsoInstant(string expr)
    {
        var failure = Assert.Throws<CronException>(() => CronSchedule.NextCronRun(expr, Start, TimeZoneInfo.Utc));

        Assert.Equal($"cron expression \"{expr}\" has no run after 2026-01-01T00:00:00.000Z", failure.Message);
    }

    [Fact]
    public void NextCronRun_FromAtTheEndOfTheDateTimeOffsetRange_GivesTheNoRunText()
    {
        var from = DateTimeOffset.FromUnixTimeMilliseconds(253_402_300_799_000L);

        var failure = Assert.Throws<CronException>(() => CronSchedule.NextCronRun("0 0 1 1 *", from, TimeZoneInfo.Utc));

        Assert.Equal("cron expression \"0 0 1 1 *\" has no run after 9999-12-31T23:59:59.000Z", failure.Message);
    }

    [Theory]
    [InlineData("@weekly", "2026-01-04T00:00:00Z")]
    [InlineData("0 0 L * *", "2026-01-31T00:00:00Z")]
    [InlineData("0 0 * * 5#2", "2026-01-09T00:00:00Z")]
    [InlineData("0 0 15W * *", "2026-01-15T00:00:00Z")]
    [InlineData("0 0 ? * *", "2026-01-02T00:00:00Z")]
    [InlineData("* * * * * * *", "2026-01-01T00:00:01Z")]
    [InlineData("0 0 29 2 *", "2028-02-29T00:00:00Z")]
    [InlineData("0 0 13 * 5", "2026-01-02T00:00:00Z")]
    [InlineData("*/20 8-9 * * 1,3", "2026-01-05T08:00:00Z")]
    public void NextCronRun_UtcZone_GivesTheFirstRunStrictlyAfterFrom(string expr, string expected)
    {
        Assert.Equal(Utc(expected), CronSchedule.NextCronRun(expr, Start, TimeZoneInfo.Utc));
    }

    [Theory]
    [InlineData("2026-06-01t10:00:00z", "2026-06-01T10:00:00Z")]
    [InlineData("2026-06-01T10:00:00z", "2026-06-01T10:00:00Z")]
    [InlineData("2026-06-01 10:00:00Z", "2026-06-01T10:00:00Z")]
    [InlineData("2026-06-01 10:00", "2026-06-01T10:00:00Z")]
    public void NextCronRun_OneTimeLowercaseOrSpaceSeparatedTimestamp_GivesThatInstant(string expr, string expected)
    {
        Assert.Equal(Utc(expected), CronSchedule.NextCronRun(expr, Start, TimeZoneInfo.Utc));
    }

    [Fact]
    public void NextCronRun_FromExactlyOnARunTime_SkipsToTheNextRun()
    {
        Assert.Equal(Utc("2028-02-29T00:00:00Z").AddYears(4), CronSchedule.NextCronRun("0 0 29 2 *", Utc("2028-02-29T00:00:00Z"), TimeZoneInfo.Utc));
    }

    [Fact]
    public void NextCronRun_FromWithMilliseconds_CutsTheMilliseconds()
    {
        var next = CronSchedule.NextCronRun("0 30 9 * * *", Start.AddMilliseconds(900), TimeZoneInfo.Utc);

        Assert.Equal(Utc("2026-01-01T09:30:00Z"), next);
        Assert.Equal(0, next.Millisecond);
    }

    [Theory]
    [InlineData("30 2 * * *", "2026-03-07T12:00:00Z", "2026-03-08T07:00:00Z")]
    [InlineData("30 2 * * *", "2026-03-08T05:00:00Z", "2026-03-08T07:00:00Z")]
    [InlineData("30 1 * * *", "2026-11-01T04:00:00Z", "2026-11-01T05:30:00Z")]
    [InlineData("30 1 * * *", "2026-11-01T05:45:00Z", "2026-11-02T06:30:00Z")]
    [InlineData("0 * * * *", "2026-11-01T05:10:00Z", "2026-11-01T06:00:00Z")]
    [InlineData("0 0 29 2 *", "2026-01-01T00:00:00Z", "2028-02-29T05:00:00Z")]
    public void NextCronRun_NewYorkZone_FollowsCronerAcrossDaylightSavingChanges(string expr, string from, string expected)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");

        Assert.Equal(Utc(expected), CronSchedule.NextCronRun(expr, Utc(from), zone));
    }

    [Theory]
    [InlineData("2026-11-01T06:30:00z", "2026-11-01T05:30:00Z")]
    [InlineData("2026-11-01T06:30:00.250z", "2026-11-01T05:30:00.250Z")]
    [InlineData("2026-11-01T05:30:00z", "2026-11-01T05:30:00Z")]
    [InlineData("2026-11-01T06:30:00Z", "2026-11-01T06:30:00Z")]
    [InlineData("2026-11-01T01:30:00z", "2026-11-01T01:30:00Z")]
    [InlineData("2026-03-08T02:30:00z", "2026-03-08T02:30:00Z")]
    public void NextCronRun_NewYorkOneTimeLowercaseZ_TakesTheEarlierInstantOfAnOverlap(string expr, string expected)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");

        Assert.Equal(Utc(expected), CronSchedule.NextCronRun(expr, Start, zone));
    }

    [Theory]
    [InlineData("2026-11-01T06:30:00z", "2026-11-01T05:30:00Z")]
    [InlineData("2026-11-01T06:30:00Z", "2026-11-01T06:30:00Z")]
    [InlineData("2026-11-01T05:30:00z", "2026-11-01T05:30:00Z")]
    [InlineData("2026-11-01t06:30:00z", "2026-11-01T05:30:00Z")]
    [InlineData("2026-03-08T07:30:00z", "2026-03-08T07:30:00Z")]
    public void NextCronRun_NewYorkOneTimeZuluSpellings_PinCaseAndDaylightSavingHandling(string expr, string expected)
    {
        var zone = TimeZoneInfo.FindSystemTimeZoneById("America/New_York");

        Assert.Equal(Utc(expected), CronSchedule.NextCronRun(expr, Utc("2026-01-01T00:00:00Z"), zone));
    }

    [Theory]
    [InlineData("2026-6-1 10:00:00Z")]
    [InlineData("2026-6-1 10:00")]
    [InlineData("June 1 2026 10:00")]
    [InlineData("2026/06/01 10:00")]
    public void NextCronRun_LegacyDateParseForm_IsRejected(string expr)
    {
        var failure = Assert.Throws<CronException>(() => CronSchedule.NextCronRun(expr, Start, TimeZoneInfo.Utc));

        Assert.Equal($"invalid cron expression \"{expr}\": Invalid ISO8601 passed to timezone parser.", failure.Message);
    }
}
