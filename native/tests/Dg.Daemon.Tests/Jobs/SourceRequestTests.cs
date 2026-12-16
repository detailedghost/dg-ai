using System.Collections.Immutable;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class SourceRequestTests
{
    private const string Sha = "0123456789abcdef0123456789abcdef01234567";

    private static DeclaredJob Job(string name, string entry) => new(name, JobFixtures.Parse(entry));

    private static RequestInput GitInput(string url, params DeclaredJob[] jobs) =>
        new("src", jobs.ToImmutableArray(), JobFixtures.Parse("{}"), []) { Url = url, Ref = null, Sha = Sha };

    [Theory]
    [InlineData("plain", "plain")]
    [InlineData("--flag=1", "--flag=1")]
    [InlineData("", "\"\"")]
    [InlineData("two words", "\"two words\"")]
    [InlineData("it's", "\"it's\"")]
    [InlineData("say \"hi\"", "\"say \\\"hi\\\"\"")]
    [InlineData("back\\slash", "\"back\\\\slash\"")]
    public void Quote_Part_QuotesOnlyWhenEmptyOrHoldingSpaceQuoteOrBackslash(string part, string expected) =>
        Assert.Equal(expected, SourceRequest.Quote(part));

    [Fact]
    public void Quote_PartWithANewline_QuotesThePartAfterSanitizing()
    {
        var text = SourceRequest.Quote("a\nb");

        Assert.Equal($"\"{Sanitize.Apply("a\nb")}\"", text);
    }

    [Fact]
    public void Format_GitSourceWithOneContinuousJob_ListsEachApprovalLineInOrder()
    {
        var input = GitInput("https://host/o/r.git", Job("web", """{"continuous":true,"argv":["./bin/run","--x","a b"],"cwd":"/c","feed":true}"""));

        var text = SourceRequest.Format(input);

        Assert.Equal(
            string.Join(
                '\n',
                "source: src",
                "url: https://host/o/r.git",
                "ref: (default branch)",
                $"sha: {Sha}",
                "job web",
                "  argv: ./bin/run --x \"a b\"",
                "  continuous: true",
                "  feed: true",
                "credential prefix: src/"
            ),
            text
        );
    }

    [Fact]
    public void Format_UrlWithAPassword_PrintsTheUrlThroughDisplayUrl()
    {
        var text = SourceRequest.Format(GitInput("https://user:hunter2@host/o/r.git", Job("web", """{"continuous":true,"argv":["x"],"cwd":"/c"}""")));

        Assert.Contains("url: https://host/o/r.git", text);
        Assert.DoesNotContain("hunter2", text);
    }

    [Fact]
    public void Format_PathSource_PrintsAPathLineInPlaceOfUrlRefAndSha()
    {
        var input = new RequestInput("tool", [Job("a", """{"every":"5m","argv":["x"],"cwd":"/c"}""")], JobFixtures.Parse("{}"), []) { Path = "/home/u/tool" };

        var text = SourceRequest.Format(input);

        Assert.StartsWith("source: tool\npath: /home/u/tool\njob a\n  argv: x\n  every: \"5m\"\n", text);
        Assert.DoesNotContain("url:", text);
        Assert.DoesNotContain("sha:", text);
    }

    [Fact]
    public void Format_RequiresBuildAndKeptState_AppendsThemInTheBunOrder()
    {
        var input = GitInput("https://host/o/r.git", Job("web", """{"continuous":true,"argv":["x"],"cwd":"/c"}""")) with
        {
            Requires = ["git", "my tool"],
            Build = ["npm", "run", "b c"],
            ExistingState = new Dictionary<string, string> { ["web"] = "/state/web" },
        };

        var lines = SourceRequest.Format(input).Split('\n');

        Assert.Equal("  state folder exists: /state/web (kept from an earlier job)", lines[7]);
        Assert.Equal("requires: git, \"my tool\"", lines[^2]);
        Assert.Equal("build: npm run \"b c\"", lines[^1]);
    }

    [Fact]
    public void Format_JobNameWithAControlCharacter_PrintsTheSanitizedName()
    {
        var text = SourceRequest.Format(GitInput("https://host/r", Job("a\u001b[31mb", """{"continuous":true,"argv":["x"],"cwd":"/c"}""")));

        Assert.DoesNotContain('\u001b', text);
    }

    [Fact]
    public void RequestInput_ToString_PrintsNoUrlUserPart()
    {
        var input = GitInput("https://user:hunter2@host/o/r.git");

        Assert.DoesNotContain("hunter2", input.ToString());
        Assert.DoesNotContain("user:", input.ToString());
    }
}
