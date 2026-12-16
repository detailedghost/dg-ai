using System.Collections.Immutable;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class SetupAnswersTests
{
    private static readonly ImmutableArray<string> Credentials = ["a/b", "c"];

    private static string ErrorOf(string text) => SetupAnswers.Parse(text, "j", Credentials).Error ?? "accepted";

    public static TheoryData<string> ParseRows => JobFixtures.Names("setup-answers", "parse");

    [Theory]
    [MemberData(nameof(ParseRows))]
    public void Parse_FixtureRow_GivesTheBunAnswersOrError(string rowName)
    {
        var row = JobFixtures.Row("setup-answers", rowName);

        var parsed = SetupAnswers.Parse(row.Text("text"), row.Text("job"), [.. row.List("credentials").Select(item => item.AsString())]);

        Assert.Equal(JobFixtures.Compact(row.At("expect")), SetupAnswerProjection.Of(parsed));
    }

    [Theory]
    [InlineData("x", "--setup is not valid JSON")]
    [InlineData("[]", "--setup must be a JSON object")]
    [InlineData("""{"version":2}""", "--setup: \"version\" must be 1")]
    [InlineData("""{"version":1,"zz":1}""", "--setup: unknown key \"zz\"")]
    [InlineData("""{"version":1,"credentials":[]}""", "--setup: \"credentials\" must be an object")]
    [InlineData("""{"version":1,"credentials":{"__proto__":{}}}""", "--setup: \"__proto__\" is not a valid credential name")]
    [InlineData("""{"version":1,"credentials":{"q":{"skip":true}}}""", "--setup: \"q\" is not a credential of job \"j\"")]
    [InlineData("""{"version":1,"credentials":{"c":{"skip":false}}}""", "--setup: \"skip\" for \"c\" must be true")]
    [InlineData(
        """{"version":1,"credentials":{"c":{"value":"a","keep":true}}}""",
        "--setup: the answer for \"c\" gives more than one of \"value\", \"source\", \"keep\" and \"skip\""
    )]
    public void Parse_BadText_GivesTheBunError(string text, string expected)
    {
        Assert.Equal(expected, ErrorOf(text));
    }

    [Fact]
    public void Parse_ValueAnswer_KeepsTheValueAndMetaWithoutPrintingTheValue()
    {
        var parsed = SetupAnswers.Parse("""{"version":1,"credentials":{"c":{"value":"s3cret","meta":{"k":"v"}}}}""", "j", Credentials);

        Assert.True(parsed.IsOk);
        var answer = parsed.Value["c"];
        Assert.Equal("value", answer.Kind);
        Assert.Equal("s3cret", answer.Value!.Reveal());
        Assert.DoesNotContain("s3cret", answer.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public void Parse_SourceAnswers_ReadTheProfile()
    {
        var withProfile = SetupAnswers.Parse("""{"version":1,"credentials":{"c":{"source":{"profile":"p"}}}}""", "j", Credentials);
        var bare = SetupAnswers.Parse("""{"version":1,"credentials":{"c":{"source":true}}}""", "j", Credentials);

        Assert.Equal("p", withProfile.Value["c"].Profile);
        Assert.Null(bare.Value["c"].Profile);
    }

    [Theory]
    [InlineData("keep", true, false, "missing", "--setup: \"c\" is missing, so \"keep\" does not fit")]
    [InlineData("skip", true, false, "missing", "--setup: \"c\" is required and missing, so \"skip\" does not fit")]
    [InlineData("source", false, false, "stored", "--setup: \"c\" has no source")]
    public void Check_AnswerThatDoesNotFitTheState_GivesTheBunError(string kind, bool required, bool hasSource, string state, string expected)
    {
        var answers = new Dictionary<string, SetupAnswer> { ["c"] = new(kind) };

        var error = SetupAnswers.Check(answers, [new AnswerContext("c", required, hasSource, state)]);

        Assert.Equal(expected, error);
    }

    [Fact]
    public void Check_AnswerThatFits_GivesNoError()
    {
        var answers = new Dictionary<string, SetupAnswer> { ["c"] = new("keep") };

        Assert.Null(SetupAnswers.Check(answers, [new AnswerContext("c", true, false, "stored")]));
    }
}
