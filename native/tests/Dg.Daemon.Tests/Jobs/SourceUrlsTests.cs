using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class SourceUrlsTests
{
    public static TheoryData<string, SourceKind> KindRows => new()
    {
        { "https://host/o/r.git", SourceKind.Git },
        { "HTTPS://host/o/r.git", SourceKind.Git },
        { "ssh://git@host/o/r.git", SourceKind.Git },
        { "git@host:o/r.git", SourceKind.Git },
        { "u:p@host:o/r.git", SourceKind.Git },
        { "https://[::1]:8080/o/r.git", SourceKind.Git },
        { "./tool.ts", SourceKind.Path },
        { "../tool.ts", SourceKind.Path },
        { "/abs/tool.ts", SourceKind.Path },
        { "~/tool.ts", SourceKind.Path },
        { "~", SourceKind.Path },
        { "C:\\tools\\tool.ts", SourceKind.Path },
        { "d:/tools/tool.ts", SourceKind.Path },
    };

    [Theory]
    [MemberData(nameof(KindRows))]
    public void Classify_SourceArgument_GivesTheBunKind(string argument, SourceKind expected) =>
        Assert.Equal(expected, SourceUrls.Classify(argument));

    public static TheoryData<string, string> ClassifyRefusals => new()
    {
        { "-x", "job add: a URL or a ref cannot start with \"-\"" },
        { "--upload-pack=x", "job add: a URL or a ref cannot start with \"-\"" },
        { "ext::sh -c id", "job add: the URL scheme \"ext::\" is not allowed" },
        { "FD::7", "job add: the URL scheme \"fd::\" is not allowed" },
        { "tool.ts", "job add: \"tool.ts\" is not a path or a URL — for a local file write ./tool.ts; for a command put it after a bare --" },
    };

    [Theory]
    [MemberData(nameof(ClassifyRefusals))]
    public void Classify_UnsafeOrAmbiguousArgument_RefusesWithTheBunText(string argument, string expected) =>
        Assert.Equal(expected, Assert.Throws<DaemonCliException>(() => SourceUrls.Classify(argument)).Message);

    public static TheoryData<string, string, string?> SplitRows => new()
    {
        { "https://host/o/r.git", "https://host/o/r.git", null },
        { "https://host/o/r.git@v1", "https://host/o/r.git", "v1" },
        { "HTTPS://host/o/r.git@main", "HTTPS://host/o/r.git", "main" },
        { "git@host:o/r.git", "git@host:o/r.git", null },
        { "git@host:o/r.git@v1", "git@host:o/r.git", "v1" },
        { "https://[::1]:8080/o/r.git", "https://[::1]:8080/o/r.git", null },
        { "https://[::1]:8080/o/r.git@v2", "https://[::1]:8080/o/r.git", "v2" },
        { "https://host/a@b/r", "https://host/a", "b/r" },
        { "https://u%3Ap@host/r", "https://u%3Ap@host/r", null },
    };

    [Theory]
    [MemberData(nameof(SplitRows))]
    public void Split_GitArgument_GivesTheBunUrlAndRef(string value, string url, string? reference) =>
        Assert.Equal(new GitArgument(url, reference), SourceUrls.Split(value));

    public static TheoryData<string, string> DisplayRows => new()
    {
        { "https://user:pw@host/o/r.git", "https://host/o/r.git" },
        { "https://a@b@host/o/r.git", "https://host/o/r.git" },
        { "https://u%3Ap@host/o/r.git", "https://host/o/r.git" },
        { "HTTPS://user:pw@host", "HTTPS://host" },
        { "https://[::1]:8080/o/r.git", "https://[::1]:8080/o/r.git" },
        { "git@host:o/r.git", "host:o/r.git" },
        { "/local/repo", "/local/repo" },
    };

    [Theory]
    [MemberData(nameof(DisplayRows))]
    public void DisplayUrl_UrlWithAUserPart_PrintsNoUserPart(string url, string expected) =>
        Assert.Equal(expected, SourceUrls.DisplayUrl(url));

    [Theory]
    [InlineData("https://user:pw@host/r")]
    [InlineData("https://user%3Apw@host/r")]
    [InlineData("https://user%3apw@host/r")]
    [InlineData("https://%E0%3a@host/r")]
    [InlineData("u:pw@host:o/r")]
    public void RefuseCredentials_PasswordInTheUserPart_RefusesWithTheBunText(string value) =>
        Assert.Equal(
            "job add: put no password in the URL — use a git credential helper or an ssh key",
            Assert.Throws<DaemonCliException>(() => SourceUrls.RefuseCredentials(value)).Message
        );

    [Theory]
    [InlineData("https://user@host/r")]
    [InlineData("https://us%40er@host/r")]
    [InlineData("git@host:o/r")]
    [InlineData("https://host/r@tag")]
    public void RefuseCredentials_UserPartWithNoPassword_Passes(string value) => SourceUrls.RefuseCredentials(value);

    [Theory]
    [InlineData("https://host/o/Repo.git", null, "repo")]
    [InlineData("https://host/o/r/", null, "r")]
    [InlineData("https://host/o/r///", null, "r")]
    [InlineData("git@host:o/R.GIT", null, "r")]
    [InlineData("git@host:r", null, "r")]
    [InlineData("https://host/o/r.git", "mine", "mine")]
    public void NameOf_GitUrl_GivesTheLowerCasedLastSegmentOrTheGivenName(string url, string? given, string expected) =>
        Assert.Equal(expected, SourceUrls.NameOf(url, given));

    [Fact]
    public void NameOf_SegmentThatIsNotAJobName_RefusesAndNamesTheSegment() =>
        Assert.Equal(
            "job add: cannot use \"Bad Name\" as a source name — give one with --name",
            Assert.Throws<DaemonCliException>(() => SourceUrls.NameOf("https://host/o/Bad Name", null)).Message
        );

    [Fact]
    public void NameOf_GivenNameThatIsNotAJobName_RefusesAndNamesTheGivenName() =>
        Assert.Equal(
            "job add: cannot use \"Bad Name\" as a source name — give one with --name",
            Assert.Throws<DaemonCliException>(() => SourceUrls.NameOf("https://host/o/r.git", "Bad Name")).Message
        );

    [Fact]
    public void GitArgument_ToString_PrintsNoUserPartAndKeepsValueEquality()
    {
        var argument = SourceUrls.Split("https://user:hunter2@host/o/r.git@v1");

        Assert.DoesNotContain("hunter2", argument.ToString());
        Assert.DoesNotContain("user", argument.ToString());
        Assert.Equal(new GitArgument("https://user:hunter2@host/o/r.git", "v1"), argument);
    }

    [Fact]
    public void GitSourceRecord_ToString_PrintsNoUrlUserPartAndNoCredentialDetail()
    {
        var record = new GitSourceRecord(
            "https://user:hunter2@host/o/r.git",
            null,
            new string('a', 40),
            ["bot"],
            new string('b', 64),
            JobFixtures.Parse("""{"token":{"source":{"type":"aws-secretsmanager","secretId":"secret-id-91","region":"r"}}}"""),
            null,
            null,
            SourceMarks.None
        );

        Assert.DoesNotContain("hunter2", record.ToString());
        Assert.DoesNotContain("user:", record.ToString());
    }

    [Fact]
    public void SourceArgumentAndDeclaredAt_ToString_PrintNoUrlUserPart()
    {
        const string url = "https://user:hunter2@host/o/r.git";
        var argument = new Dg.Daemon.Commands.Job.SourceArgument(url, [], [], "src", true);
        var at = new DeclaredAt(new DeclarationContext("src", "/clone", "/state"), url, DateTimeOffset.UnixEpoch, TimeZoneInfo.Utc);

        Assert.DoesNotContain("hunter2", argument.ToString());
        Assert.DoesNotContain("hunter2", at.ToString());
    }
}
