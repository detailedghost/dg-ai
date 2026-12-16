using System.Text;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class FeedParseTests
{
    private static byte[] Utf8(string text) => Encoding.UTF8.GetBytes(text);

    public static TheoryData<string> Rows => JobFixtures.Names("parse", "feed");

    [Theory]
    [MemberData(nameof(Rows))]
    public void ParseFeedLines_FixtureRow_GivesTheBunItemsOrError(string rowName)
    {
        var row = JobFixtures.Row("parse", rowName);

        var parsed = FeedParse.ParseFeedLines(Convert.FromBase64String(row.Text("stdoutBase64")));

        Assert.Equal(JobFixtures.Compact(row.At("expect")), FeedProjection.Of(parsed));
    }

    [Fact]
    public void ParseFeedLines_DuplicateIds_KeepTheFirstItem()
    {
        var parsed = FeedParse.ParseFeedLines(
            Utf8("{\"id\":\"a\",\"title\":\"T\"}\n{\"id\":\"a\",\"title\":\"dup\"}\n{\"id\":\"b\",\"title\":\"U\",\"meta\":\"m\",\"url\":\"http://x\"}")
        );

        Assert.True(parsed.IsOk);
        Assert.Equal(["a", "b"], parsed.Value.Select(item => item.Fingerprint));
        Assert.Equal("T", parsed.Value[0].Title);
        Assert.Equal(("m", "http://x"), (parsed.Value[1].Meta, parsed.Value[1].Url));
    }

    [Theory]
    [InlineData("nope", "line 1: not valid JSON")]
    [InlineData("[]", "line 1: expected a JSON object")]
    [InlineData("{\"id\":\"\"}", "line 1: \"id\" must be a non-empty string")]
    [InlineData("{\"id\":\"a\"}", "line 1: \"title\" must be a non-empty string")]
    [InlineData("{\"id\":\"a\",\"title\":\"t\",\"meta\":1}", "line 1: \"meta\" must be a string")]
    [InlineData("{\"id\":\"x\",\"title\":\"t\"}\nbad", "line 2: not valid JSON")]
    public void ParseFeedLines_BadLine_GivesTheBunErrorWithItsLineNumber(string stdout, string expected)
    {
        Assert.Equal(expected, FeedParse.ParseFeedLines(Utf8(stdout)).Error);
    }

    [Fact]
    public void ParseFeedLines_BlankLinesAndCarriageReturns_AreSkippedButCounted()
    {
        var parsed = FeedParse.ParseFeedLines(Utf8("\n\n  \n{\"id\":\"z\",\"title\":\"t\"}\r\nbad"));

        Assert.Equal("line 5: not valid JSON", parsed.Error);
        Assert.Equal(["z"], FeedParse.ParseFeedLines(Utf8("\n\n  \n{\"id\":\"z\",\"title\":\"t\"}\r\n")).Value.Select(item => item.Fingerprint));
    }

    [Fact]
    public void ParseFeedLines_NullUrl_IsAbsent()
    {
        var parsed = FeedParse.ParseFeedLines(Utf8("{\"id\":\"a\",\"title\":\"t\",\"url\":null}"));

        Assert.Null(parsed.Value[0].Url);
    }

    [Fact]
    public void ParseFeedLines_NonUtf8Byte_BecomesTheReplacementCharacter()
    {
        byte[] stdout = [.. "{\"id\":\"a"u8, 0xFF, .. "\",\"title\":\"t\"}"u8];

        var parsed = FeedParse.ParseFeedLines(stdout);

        Assert.Equal("a\ufffd", parsed.Value[0].Fingerprint);
    }
}
