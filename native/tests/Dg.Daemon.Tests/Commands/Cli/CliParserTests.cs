using System.Text.Json;
using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon.Tests.Commands.Cli;

public sealed class CliParserTests
{
    private static CliResult Parse(params string[] argv) => CliParser.Parse(DaemonCommandTree.Load(), argv);

    private static CliResult.Matched Matched(params string[] argv) => Assert.IsType<CliResult.Matched>(Parse(argv));

    private static CliResult.UsageError Usage(params string[] argv) => Assert.IsType<CliResult.UsageError>(Parse(argv));

    private static CliResult.HelpRequested Help(params string[] argv) => Assert.IsType<CliResult.HelpRequested>(Parse(argv));

    [Fact]
    public void Parse_LongOptionWithEqualsAndValue_RecordsTheValueFromCli()
    {
        var parsed = Matched("job", "add", "x.sh", "--name=x");

        Assert.Equal(["job", "add"], parsed.Path);
        Assert.Equal(["x.sh"], parsed.Arguments);
        Assert.Equal(new OptionValue("x", "cli"), parsed.Options["name"]);
    }

    [Fact]
    public void Parse_LongOptionWithSeparateValue_RecordsTheValueFromCli()
    {
        var parsed = Matched("job", "add", "--name", "x", "--", "echo");

        Assert.Equal("x", parsed.Options["name"].Value);
    }

    [Fact]
    public void Parse_ShortOptionGluedToItsValue_RecordsTheValue()
    {
        var parsed = Matched("job", "logs", "-n3", "x");

        Assert.Equal(new OptionValue("3", "cli"), parsed.Options["lines"]);
        Assert.Equal(["x"], parsed.Arguments);
    }

    [Fact]
    public void Parse_GroupedShortFlagsEndingInAnOptionWithValue_RecordsBoth()
    {
        var parsed = Matched("job", "logs", "-fn", "5", "x");

        Assert.Equal(new OptionValue(true, "cli"), parsed.Options["follow"]);
        Assert.Equal(new OptionValue("5", "cli"), parsed.Options["lines"]);
        Assert.Equal(["x"], parsed.Arguments);
    }

    [Fact]
    public void Parse_OptionWithDefaultAndNoFlag_RecordsTheDefaultSource()
    {
        var parsed = Matched("job", "logs", "x");

        Assert.Equal(new OptionValue("40", "default"), parsed.Options["lines"]);
        Assert.DoesNotContain("follow", parsed.Options.Keys);
    }

    [Fact]
    public void Parse_RepeatedCollectingOption_RecordsEachValueInOrder()
    {
        var parsed = Matched("job", "add", "--env", "A", "--env", "B", "--credential", "c=D", "y");

        var env = Assert.IsAssignableFrom<IReadOnlyList<string>>(parsed.Options["env"].Value);
        Assert.Equal(["A", "B"], env);
        Assert.Equal("cli", parsed.Options["env"].Source);
        Assert.Equal(["y"], parsed.Arguments);
    }

    [Fact]
    public void Parse_BareDoubleDash_KeepsEveryLaterTokenAsAnArgumentAndRecordsItsIndex()
    {
        string[] argv = ["job", "add", "--", "cmd", "--name", "x"];

        var parsed = Matched(argv);

        Assert.Equal(["cmd", "--name", "x"], parsed.Arguments);
        Assert.Equal(2, parsed.DashDashIndex);
        Assert.Equal(argv, parsed.RawArgs);
        Assert.DoesNotContain("name", parsed.Options.Keys);
    }

    [Fact]
    public void Parse_NoDoubleDash_RecordsMinusOne()
    {
        Assert.Equal(-1, Matched("status").DashDashIndex);
    }

    [Fact]
    public void Parse_VariadicArgumentGivenSeveralValues_KeepsThemAll()
    {
        Assert.Equal(["a", "b", "c"], Matched("job", "add", "a", "b", "c").Arguments);
    }

    [Fact]
    public void Parse_OptionalArgumentOmitted_Matches()
    {
        Assert.Equal(["job", "status"], Matched("job", "status").Path);
        Assert.Equal(["x"], Matched("job", "status", "x").Arguments);
    }

    [Fact]
    public void Parse_FlagRepeatedWithNoValue_Matches()
    {
        Assert.Equal(new OptionValue(true, "cli"), Matched("stop", "--force", "--force").Options["force"]);
    }

    [Theory]
    [InlineData("help")]
    [InlineData("-h")]
    [InlineData("--help")]
    public void Parse_HelpAtTheRoot_AsksForTheRootHelpOnStdout(string word)
    {
        var help = Help(word);

        Assert.Empty(help.Path);
        Assert.False(help.ToStderr);
    }

    public static TheoryData<string[]> VerbHelpForms() =>
        new() { new[] { "job", "logs", "-h" }, new[] { "job", "logs", "--help" }, new[] { "job", "help", "logs" } };

    [Theory]
    [MemberData(nameof(VerbHelpForms))]
    public void Parse_HelpOfAVerb_AsksForThatVerbHelpOnStdout(string[] argv)
    {
        var help = Help(argv);

        Assert.Equal(["job", "logs"], help.Path);
        Assert.False(help.ToStderr);
    }

    [Fact]
    public void Parse_HelpFlagBeforeAnExcessArgument_StillAsksForHelp()
    {
        Assert.Equal(["status"], Help("status", "-h", "extra").Path);
    }

    [Fact]
    public void Parse_HelpCommandWithTwoWords_AsksForTheHelpOfTheFirst()
    {
        Assert.Equal(["job"], Help("help", "job", "logs").Path);
    }

    [Fact]
    public void Parse_HelpCommandOfAnUnknownName_AsksForTheRootHelpOnStderr()
    {
        var help = Help("help", "bogus");

        Assert.Empty(help.Path);
        Assert.True(help.ToStderr);
    }

    public static TheoryData<string[]> GroupsWithNoVerb() => new() { Array.Empty<string>(), new[] { "job" }, new[] { "autostart" }, new[] { "origin" }, new[] { "sessions" } };

    [Theory]
    [MemberData(nameof(GroupsWithNoVerb))]
    public void Parse_GroupWithNoVerb_AsksForItsHelpOnStderr(string[] argv)
    {
        var help = Help(argv);

        Assert.Equal(argv, help.Path);
        Assert.True(help.ToStderr);
    }

    [Fact]
    public void Parse_UnknownOption_GivesTheCommanderMessage()
    {
        var error = Usage("job", "logs", "--bogus");

        Assert.Equal("error: unknown option '--bogus'", error.Message);
        Assert.Equal(["job", "logs"], error.Path);
    }

    [Fact]
    public void Parse_NearMissOption_AddsTheSuggestionLine()
    {
        Assert.Equal("error: unknown option '--line'\n(Did you mean --lines?)", Usage("job", "logs", "--line", "3", "x").Message);
    }

    [Fact]
    public void Parse_UnknownShortOption_GivesNoSuggestion()
    {
        Assert.Equal("error: unknown option '-j'", Usage("start", "-j").Message);
    }

    [Fact]
    public void Parse_ValueGivenToAFlagWithEquals_IsAnUnknownOptionWithItsSuggestion()
    {
        Assert.Equal("error: unknown option '--json=1'\n(Did you mean --json?)", Usage("start", "--json=1").Message);
    }

    [Fact]
    public void Parse_UnknownCommand_GivesTheCommanderMessageAndSuggestion()
    {
        var error = Usage("job", "lgs");

        Assert.Equal("error: unknown command 'lgs'\n(Did you mean logs?)", error.Message);
        Assert.Equal(["job"], error.Path);
    }

    [Fact]
    public void Parse_UnknownCommandAtTheRoot_SuggestsTheNearestGroup()
    {
        Assert.Equal("error: unknown command 'jb'\n(Did you mean job?)", Usage("jb").Message);
    }

    [Fact]
    public void Parse_HiddenWordWithAnExtraArgument_IsAnUnknownCommand()
    {
        Assert.Equal("error: unknown command '__prestart'\n(Did you mean restart?)", Usage("__prestart", "x").Message);
    }

    [Fact]
    public void Parse_MissingRequiredArgument_GivesTheCommanderMessage()
    {
        Assert.Equal("error: missing required argument 'name'", Usage("job", "logs").Message);
        Assert.Equal("error: missing required argument 'shell'", Usage("completion").Message);
    }

    [Fact]
    public void Parse_TooManyArguments_GivesTheCommanderMessage()
    {
        Assert.Equal("error: too many arguments for 'status'. Expected 0 arguments but got 1: extra.", Usage("status", "extra").Message);
        Assert.Equal("error: too many arguments for 'logs'. Expected 1 argument but got 2: a, b.", Usage("job", "logs", "a", "b").Message);
        Assert.Equal("error: too many arguments for 'serve'. Expected 0 arguments but got 1: x.", Usage("serve", "x").Message);
    }

    [Fact]
    public void Parse_OptionWithNoValueAtTheEnd_GivesTheOptionArgumentMissingMessage()
    {
        Assert.Equal("error: option '-n, --lines <n>' argument missing", Usage("job", "logs", "x", "--lines").Message);
        Assert.Equal("error: option '-n, --lines <n>' argument missing", Usage("job", "logs", "-fn").Message);
        Assert.Equal("error: option '--name <name>' argument missing", Usage("job", "add", "y", "--name").Message);
    }

    [Fact]
    public void Parse_ArgumentOutsideItsChoices_GivesTheInvalidArgumentMessage()
    {
        Assert.Equal(
            "error: command-argument value 'nope' is invalid for argument 'shell'. Allowed choices are bash, zsh, fish.",
            Usage("completion", "nope").Message
        );
    }

    [Fact]
    public void Parse_ShortOptionOfAnotherVerb_IsUnknownHere()
    {
        Assert.Equal("error: unknown option '-n'", Usage("job", "add", "-n").Message);
    }

    [Fact]
    public void Parse_Version_IsAnUnknownOptionForTheParser()
    {
        Assert.Equal("error: unknown option '--version'", Usage("--version").Message);
        Assert.Equal("error: unknown option '-V'", Usage("-V").Message);
    }

    [Fact]
    public void ToString_MatchedAndUsageResults_PrintNoArgvValue()
    {
        const string Secret = "hunter2-token-value";

        var matched = Matched("job", "add", $"--name={Secret}", "--", Secret).ToString();
        var excess = Usage("status", Secret).ToString();

        Assert.DoesNotContain(Secret, matched);
        Assert.DoesNotContain(Secret, excess);
    }

    [Fact]
    public void Parse_HelpFlagAfterDoubleDash_IsAnArgumentNotAHelpRequest()
    {
        var parsed = Matched("job", "logs", "--", "-h");

        Assert.Equal(["-h"], parsed.Arguments);
        Assert.Equal(2, parsed.DashDashIndex);
    }

    [Fact]
    public void Parse_DoubleDashBeforeAVerbWord_StillSelectsTheVerb()
    {
        var parsed = Matched("--", "status");

        Assert.Equal(["status"], parsed.Path);
        Assert.Empty(parsed.Arguments);
    }

    [Fact]
    public void Parse_RepeatedNonCollectingOption_KeepsTheLastValue()
    {
        Assert.Equal("2", Matched("job", "logs", "x", "-n", "1", "-n", "2").Options["lines"].Value);
    }

    [Fact]
    public void Parse_OptionValueThatLooksLikeAnOption_IsTakenAsTheValue()
    {
        Assert.Equal("-5", Matched("job", "logs", "x", "--lines", "-5").Options["lines"].Value);
    }

    [Fact]
    public void Parse_EqualsFormWithNoText_RecordsAnEmptyValue()
    {
        Assert.Equal(new OptionValue("", "cli"), Matched("job", "logs", "x", "--lines=").Options["lines"]);
    }

    [Fact]
    public void Parse_GroupFollowedByAnUnknownOption_IsAnUnknownOptionOfTheGroup()
    {
        var error = Usage("job", "--bogus");

        Assert.Equal("error: unknown option '--bogus'", error.Message);
        Assert.Equal(["job"], error.Path);
    }

    [Fact]
    public void Parse_ShortFlagWithEqualsValue_ReadsTheEqualsSignAsAFlagLetter()
    {
        Assert.Equal("error: unknown option '-=1'", Usage("job", "logs", "x", "-f=1").Message);
    }

    [Fact]
    public void Parse_UnknownOptionAmongValidOnes_ReportsTheUnknownOneFromTheVerbPath()
    {
        var error = Usage("job", "logs", "x", "-n", "1", "--bogus");

        Assert.Equal("error: unknown option '--bogus'", error.Message);
        Assert.Equal(["job", "logs"], error.Path);
    }

    [Fact]
    public void Parse_EveryVerbOfTheTree_MatchesItsValidArgvAtItsOwnPath()
    {
        foreach (var (path, tail) in ProgramRig.ValidArgv)
        {
            string[] argv = [.. path.Split(' '), .. tail];

            var parsed = Matched(argv);

            Assert.Equal(path.Split(' '), parsed.Path);
        }
    }

    [Fact]
    public void Parse_RawArgs_HoldTheArgvAsGiven()
    {
        string[] argv = ["job", "logs", "-fn", "5", "x"];

        Assert.Equal(argv, Matched(argv).RawArgs);
    }

    public static TheoryData<string> GoldenNames() => HelpFixtures.ParseNames();

    [Theory]
    [MemberData(nameof(GoldenNames))]
    public void Parse_GoldenArgv_EqualsTheCommanderResult(string name)
    {
        var golden = HelpFixtures.ParseGoldens().Single(item => item.GetProperty("name").GetString() == name);
        var argv = golden.GetProperty("argv").EnumerateArray().Select(item => item.GetString()!).ToArray();

        var parsed = Matched(argv);

        Assert.Equal(Strings(golden.GetProperty("path")), parsed.Path);
        Assert.Equal(Strings(golden.GetProperty("args")), parsed.Arguments);
        Assert.Equal(Strings(golden.GetProperty("rawArgs")), parsed.RawArgs);
        Assert.Equal(golden.GetProperty("dashDashIndex").GetInt32(), parsed.DashDashIndex);
        var options = golden.GetProperty("options");
        Assert.Equal(options.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal), parsed.Options.Keys.Order(StringComparer.Ordinal));
        foreach (var property in options.EnumerateObject())
        {
            Assert.Equal(property.Value.GetProperty("source").GetString(), parsed.Options[property.Name].Source);
            Assert.Equal(property.Value.GetProperty("value").GetRawText(), Json(parsed.Options[property.Name].Value));
        }
    }

    private static string[] Strings(JsonElement array) => [.. array.EnumerateArray().Select(item => item.GetString()!)];

    private static string Quote(string text) => "\"" + text.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal) + "\"";

    private static string Json(object value) =>
        value switch
        {
            string text => Quote(text),
            bool flag => flag ? "true" : "false",
            IReadOnlyList<string> list => "[" + string.Join(",", list.Select(item => Quote(item))) + "]",
            _ => throw new InvalidOperationException($"unexpected option value {value.GetType()}"),
        };
}
