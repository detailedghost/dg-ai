using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class JobConfigTests
{
    private static readonly DateTimeOffset Now = new(2026, 1, 1, 0, 0, 0, TimeSpan.Zero);

    private static ParsedJob Entry(string name, string rawJson) =>
        JobConfig.ParseJobEntry(name, JobFixtures.Parse(rawJson), Now, TimeZoneInfo.Utc);

    private static string Project(string name, string rawJson) => JobProjection.Of(Entry(name, rawJson));

    private static string Rejected(string name, string rawJson) =>
        Entry(name, rawJson) is RejectedJob rejected ? rejected.Error : "accepted";

    private const string Head = "{\"continuous\":true,\"argv\":[\"a\"],\"cwd\":\"/tmp\"";

    public static TheoryData<string> ConfigEntryRows => JobFixtures.Names("config", "entry");

    [Theory]
    [MemberData(nameof(ConfigEntryRows))]
    public void ParseJobEntry_FixtureRow_GivesTheBunValueOrError(string rowName)
    {
        var row = JobFixtures.Row("config", rowName);
        var now = DateTimeOffset.Parse(row.Text("now"), System.Globalization.CultureInfo.InvariantCulture);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(row.Text("tz"));

        var parsed = JobConfig.ParseJobEntry(row.Text("jobName"), JobFixtures.Parse(row.Text("rawJson")), now, zone);

        Assert.Equal(JobFixtures.Compact(row.At("expect")), JobProjection.Of(parsed));
    }

    public static TheoryData<string> ConfigTableRows => JobFixtures.Names("config", "table");

    [Theory]
    [MemberData(nameof(ConfigTableRows))]
    public void ParseJobs_FixtureRow_GivesTheBunRowsForEachView(string rowName)
    {
        var row = JobFixtures.Row("config", rowName);
        var now = DateTimeOffset.Parse(row.Text("now"), System.Globalization.CultureInfo.InvariantCulture);
        var zone = TimeZoneInfo.FindSystemTimeZoneById(row.Text("tz"));
        var config = JobFixtures.Parse(row.Text("configJson"));

        Assert.Equal(JobFixtures.Compact(row.At("all")), JobProjection.Of(JobConfig.ParseJobs(config, now, zone)));
        Assert.Equal(JobFixtures.Compact(row.At("continuous")), JobProjection.Of(JobConfig.ParseContinuousJobs(config, now, zone)));
        Assert.Equal(JobFixtures.Compact(row.At("scheduled")), JobProjection.Of(JobConfig.ParseScheduledJobs(config, now, zone)));
        Assert.Equal(row.Long("enabledScheduled"), JobConfig.CountEnabledScheduled(config, now, zone));
    }

    public static TheoryData<string> ConfigEnvNameRows => JobFixtures.Names("config", "envName");

    [Theory]
    [MemberData(nameof(ConfigEnvNameRows))]
    public void EnvNameProblem_FixtureRow_GivesTheBunText(string rowName)
    {
        var row = JobFixtures.Row("config", rowName);

        Assert.Equal(row.TextOrNull("expect"), JobConfig.EnvNameProblem(row.Text("value")));
    }

    [Fact]
    public void ParseJobEntry_FiveDotZeroAndFiveE3_AreIntegers()
    {
        Assert.Contains("\"stopTimeoutMs\":5,", Project("j", Head + ",\"stopTimeoutMs\":5.0}"));
        Assert.Contains("\"stopTimeoutMs\":5000,", Project("j", Head + ",\"stopTimeoutMs\":5e3}"));
    }

    [Fact]
    public void ParseJobEntry_NumberAboveTwoToThe53_FailsTheRange()
    {
        Assert.Equal(
            "\"stopTimeoutMs\" must be an integer from 1 to 240000",
            Rejected("j", Head + ",\"stopTimeoutMs\":9007199254740993}")
        );
    }

    [Fact]
    public void ParseJobEntry_NegativeZeroTimeout_FailsTheMinimum()
    {
        Assert.Equal(
            "\"timeoutMs\" must be a whole number of 1 or more",
            Rejected("j", """{"every":"5m","argv":["a"],"cwd":"/tmp","timeoutMs":-0}""")
        );
    }

    [Fact]
    public void ParseJobEntry_DuplicateKey_TheLastValueWins()
    {
        Assert.Contains("\"argv\":[\"b\"]", Project("j", """{"continuous":true,"argv":["x"],"cwd":"/tmp","argv":["b"]}"""));
    }

    [Fact]
    public void ParseJobEntry_ProtoKey_IsAnUnknownKey()
    {
        Assert.Equal("unknown key(s): __proto__", Rejected("j", Head + ",\"__proto__\":1}"));
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("5")]
    public void ParseJobEntry_ValueThatIsNotARecord_MustBeAnObject(string raw)
    {
        Assert.Equal("must be an object", Rejected("j", raw));
    }

    [Fact]
    public void ParseJobEntry_UnknownKeys_ListIntegerLikeKeysFirstThenInsertionOrder()
    {
        Assert.Equal("unknown key(s): 2, 10, zz", Rejected("j", """{"zz":1,"10":1,"2":1,"continuous":true}"""));
    }

    [Fact]
    public void ParseJobEntry_BadName_GivesTheLabelRule()
    {
        Assert.Equal(
            "label must be 1-64 lowercase letters, digits or hyphens, starting with a letter or digit",
            Rejected("Bad Name", "{}")
        );
    }

    [Fact]
    public void ParseJobEntry_BadSchedule_WrapsTheCronMessage()
    {
        Assert.Equal(
            "\"schedule\": invalid cron expression \"nope\": CronPattern: invalid configuration format ('nope'), exactly five, six, or seven space separated parts are required.",
            Rejected("j", """{"schedule":"nope","argv":["a"],"cwd":"/tmp"}""")
        );
    }

    [Theory]
    [InlineData("0s", "\"every\": every: interval must be greater than zero, got \"0s\"")]
    [InlineData("1.5h", "\"every\": every: expected a count and a unit of s, m or h (for example 15m), got \"1.5h\"")]
    public void ParseJobEntry_BadEvery_WrapsTheDurationMessage(string every, string expected)
    {
        Assert.Equal(expected, Rejected("j", $$"""{"every":"{{every}}","argv":["a"],"cwd":"/tmp"}"""));
    }

    [Fact]
    public void ParseJobEntry_EveryWithPaddingSpaces_KeepsTheRawText()
    {
        Assert.Contains("\"every\":\" 5m \"", Project("j", """{"every":" 5m ","argv":["a"],"cwd":"/tmp"}"""));
    }

    [Fact]
    public void ParseJobEntry_ValidSchedule_IsAScheduledJobWithoutReadingTheClock()
    {
        var parsed = Entry("j", """{"schedule":"0 9 * * *","argv":["a"],"cwd":"/tmp","enabled":true}""");

        Assert.IsType<ScheduledJob>(parsed);
    }

    [Fact]
    public void ParseJobEntry_ContinuousEntry_IsAContinuousJob()
    {
        Assert.IsType<ContinuousJob>(Entry("j", Head + "}"));
    }

    [Fact]
    public void ParseJobs_ConfigWithoutJobs_IsEmpty()
    {
        Assert.Empty(JobConfig.ParseJobs(JobFixtures.Parse("{}"), Now, TimeZoneInfo.Utc));
    }

    [Fact]
    public void ParseJobs_JobsThatIsNotAnObject_GivesOneRejectedRowNamedJobs()
    {
        var rows = JobConfig.ParseJobs(JobFixtures.Parse("""{"jobs":[]}"""), Now, TimeZoneInfo.Utc);

        Assert.Equal("""[{"ok":false,"name":"jobs","error":"must be an object keyed by name"}]""", JobProjection.Of(rows));
    }

    [Fact]
    public void CountEnabledScheduled_CountsOnlyEnabledValidScheduledRows()
    {
        var config = JobFixtures.Parse(
            """
            {"jobs":{
              "a":{"schedule":"0 9 * * *","argv":["x"],"cwd":"/t","enabled":true},
              "b":{"every":"5m","argv":["x"],"cwd":"/t"},
              "c":{"continuous":true,"argv":["x"],"cwd":"/t","enabled":true},
              "d":{"every":"zz","argv":["x"],"cwd":"/t","enabled":true}}}
            """
        );

        Assert.Equal(1, JobConfig.CountEnabledScheduled(config, Now, TimeZoneInfo.Utc));
    }

    [Theory]
    [InlineData("", "environment variable \"\" must match ^[A-Za-z_][A-Za-z0-9_]*$")]
    [InlineData("dg_x", "environment variable \"dg_x\" starts with DG_, which dg sets")]
    [InlineData("LD_PRELOAD", "environment variable \"LD_PRELOAD\" can change how a program loads code or finds its tools")]
    [InlineData("__proto__", "environment variable \"__proto__\" cannot hold a credential")]
    [InlineData("1a", "environment variable \"1a\" must match ^[A-Za-z_][A-Za-z0-9_]*$")]
    public void EnvNameProblem_BadName_GivesTheBunText(string name, string expected)
    {
        Assert.Equal(expected, JobConfig.EnvNameProblem(name));
    }

    [Fact]
    public void EnvNameProblem_ValidAndOverlongNames_FollowTheBunRules()
    {
        Assert.Null(JobConfig.EnvNameProblem("A_b"));
        Assert.Equal(
            "environment variable name is longer than 64 characters",
            JobConfig.EnvNameProblem(new string('a', 65))
        );
    }
}
