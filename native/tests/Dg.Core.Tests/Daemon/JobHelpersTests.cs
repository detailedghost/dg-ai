using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Paths;

namespace Dg.Core.Tests.Daemon;

public sealed class JobHelpersTests
{
    private const string File = "jobs/config/rows.json";

    public static TheoryData<string> JobNameRows => DaemonFixtures.RowNames(File, where: row => row.Text("op") == "jobName");

    public static TheoryData<string> InsideRootRows => DaemonFixtures.RowNames(File, where: row => row.Text("op") == "insideRoot");

    public static TheoryData<string> InjectionRows => DaemonFixtures.RowNames(File, where: row => row.Text("op") == "injectionEnv");

    [Theory]
    [MemberData(nameof(JobNameRows))]
    public void IsJobName_FixtureRow_GivesTheBunAnswer(string name)
    {
        var row = DaemonFixtures.Row(File, name);

        Assert.Equal(row.Flag("expect"), JobNames.IsJobName(row.Text("value")!));
    }

    [Theory]
    [MemberData(nameof(InsideRootRows))]
    public void InsideRoot_FixtureRow_GivesTheBunAnswerForThePlatform(string name)
    {
        var row = DaemonFixtures.Row(File, name);
        var platform = row.Text("platform") == "win32" ? DgPlatform.Windows : DgPlatform.Linux;

        Assert.Equal(row.Flag("expect"), JobPaths.InsideRoot(row.Text("root")!, row.Text("dir")!, PathFlavor.For(platform)));
    }

    [Theory]
    [MemberData(nameof(InjectionRows))]
    public void IsInjectionEnvName_FixtureRow_GivesTheBunAnswer(string name)
    {
        var row = DaemonFixtures.Row(File, name);

        Assert.Equal(row.Flag("expect"), EnvNames.IsInjectionEnvName(row.Text("value")!));
    }

    [Theory]
    [InlineData("a", true)]
    [InlineData("0-x", true)]
    [InlineData("-a", false)]
    [InlineData("A", false)]
    [InlineData("a_b", false)]
    [InlineData("", false)]
    [InlineData("con", false)]
    [InlineData("com1", false)]
    [InlineData("lpt9", false)]
    [InlineData("com0", true)]
    [InlineData("console", true)]
    public void IsJobName_ReservedWindowsDevicesAndBadShapes_AreRefused(string name, bool expected)
    {
        Assert.Equal(expected, JobNames.IsJobName(name));
    }

    [Fact]
    public void IsJobName_SixtyFourCharactersPass_SixtyFiveFail()
    {
        Assert.True(JobNames.IsJobName(new string('a', 64)));
        Assert.False(JobNames.IsJobName(new string('a', 65)));
    }

    [Fact]
    public void JobSourceDir_ValidSource_JoinsUnderTheJobsDirectory()
    {
        Assert.Equal("/jobs/src-a", JobNames.JobSourceDir("/jobs", "src-a"));
    }

    [Theory]
    [InlineData(@"C:\jobs", "src-a", @"C:\jobs\src-a")]
    [InlineData(@"\\server\share\jobs", "src-a", @"\\server\share\jobs\src-a")]
    public void JobSourceDir_WindowsFormRoot_JoinsWithBackslashes(string root, string source, string expected)
    {
        Assert.Equal(expected, JobNames.JobSourceDir(root, source));
    }

    [Theory]
    [InlineData("/state/jobs", "a", "/state/jobs/a")]
    [InlineData(@"C:\state\jobs", "a", @"C:\state\jobs\a")]
    [InlineData(@"\\server\share\state", "a", @"\\server\share\state\a")]
    public void JobStateDir_RootFlavor_DecidesTheSeparator(string root, string name, string expected)
    {
        Assert.Equal(expected, JobNames.JobStateDir(root, name));
    }

    [Fact]
    public void JobSourceDir_BadSource_GivesTheBunText()
    {
        var failure = Assert.Throws<ArgumentException>(() => JobNames.JobSourceDir("/jobs", "../x"));

        Assert.Equal("dg paths: \"../x\" is not a valid job or source name", failure.Message);
    }

    [Theory]
    [InlineData("LD_PRELOAD", true)]
    [InlineData("ld_preload", true)]
    [InlineData("NODE_OPTIONS", true)]
    [InlineData("PATH", true)]
    [InlineData("HTTPS_PROXY", true)]
    [InlineData("GIT_DIR", true)]
    [InlineData("NPM_CONFIG_REGISTRY", true)]
    [InlineData("PATHEXT", false)]
    [InlineData("MY_TOKEN", false)]
    [InlineData("ENVIRONMENT", false)]
    public void IsInjectionEnvName_FollowsTheBunPattern(string name, bool expected)
    {
        Assert.Equal(expected, EnvNames.IsInjectionEnvName(name));
    }

    [Theory]
    [InlineData("/r", "/r/a", true)]
    [InlineData("/r", "/r", false)]
    [InlineData("/r", "/rr", false)]
    [InlineData("/r", "/r/a/../..", false)]
    [InlineData("/r/", "/r/a/b", true)]
    public void InsideRoot_Posix_IsStrict(string root, string dir, bool expected)
    {
        Assert.Equal(expected, JobPaths.InsideRoot(root, dir, PathFlavor.For(DgPlatform.Linux)));
    }

    [Fact]
    public void InsideRoot_Windows_ComparesCaseInsensitively()
    {
        Assert.True(JobPaths.InsideRoot("C:\\Jobs", "c:\\jobs\\a", PathFlavor.For(DgPlatform.Windows)));
        Assert.False(JobPaths.InsideRoot("C:\\Jobs", "c:\\jobs", PathFlavor.For(DgPlatform.Windows)));
    }

    [Theory]
    [InlineData(@"\\server\share\repo", @"\\server\other\..\share\repo\run.exe", false)]
    [InlineData(@"\\server\share\repo", @"\\server\share\repo\run.exe", true)]
    [InlineData(@"\\server\share\repo", @"\\SERVER\Share\Repo\Run.exe", true)]
    [InlineData(@"\\server\share\repo", @"\\server\share\repo\..\x", false)]
    public void InsideRoot_WindowsUncPaths_ResolvesDotSegmentsBeforeComparing(string root, string dir, bool expected)
    {
        Assert.Equal(expected, JobPaths.InsideRoot(root, dir, PathFlavor.For(DgPlatform.Windows)));
    }

    [Fact]
    public void Describe_Exception_GivesItsMessage()
    {
        Assert.Equal("boom", ErrorText.Describe(new InvalidOperationException("boom")));
    }

    [Theory]
    [InlineData("{}", true)]
    [InlineData("{\"a\":1}", true)]
    [InlineData("[]", false)]
    [InlineData("null", false)]
    [InlineData("5", false)]
    [InlineData("\"s\"", false)]
    public void IsRecord_OnlyAPlainObjectIsARecord(string json, bool expected)
    {
        Assert.Equal(expected, JsRecords.IsRecord(JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(json))));
    }
}
