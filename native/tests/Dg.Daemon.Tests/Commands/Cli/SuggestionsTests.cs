using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon.Tests.Commands.Cli;

public sealed class SuggestionsTests
{
    private static readonly string[] JobVerbs =
        ["add", "list", "status", "enable", "setup", "disable", "start", "stop", "restart", "update", "remove", "logs"];

    private static readonly string[] LogsFlags = ["--lines", "--follow", "--help"];

    public static TheoryData<string, string[], string> Table() =>
        new()
        {
            { "lgs", JobVerbs, "\n(Did you mean logs?)" },
            { "--line", LogsFlags, "\n(Did you mean --lines?)" },
            { "--fol", LogsFlags, "\n(Did you mean --follow?)" },
            { "sta", ["start", "status", "stop", "restart"], "\n(Did you mean one of start, stop?)" },
            { "stat", ["start", "status", "stop", "restart"], "\n(Did you mean start?)" },
            { "rmove", ["remove", "restart", "status"], "\n(Did you mean remove?)" },
            { "--hlp", ["--help", "--json"], "\n(Did you mean --help?)" },
            { "--jsn", ["--json", "--help"], "\n(Did you mean --json?)" },
            { "xyz", ["add", "list"], "" },
            { "lis", ["list", "logs"], "\n(Did you mean list?)" },
            { "sesions", ["sessions", "status"], "\n(Did you mean sessions?)" },
            { "--env-fil", ["--env-file", "--env", "--help"], "\n(Did you mean --env-file?)" },
            { "--stp-timeout", ["--stop-timeout", "--timeout"], "\n(Did you mean --stop-timeout?)" },
            { "start", ["start"], "\n(Did you mean start?)" },
            { "--timeot", ["--timeout", "--stop-timeout"], "\n(Did you mean --timeout?)" },
        };

    [Theory]
    [MemberData(nameof(Table))]
    public void Similar_NearMissWord_GivesTheCommanderSuggestionText(string word, string[] candidates, string expected)
    {
        Assert.Equal(expected, Suggestions.Similar(word, candidates));
    }

    [Fact]
    public void Similar_NoCandidates_GivesNoText()
    {
        Assert.Equal("", Suggestions.Similar("logs", []));
    }

    [Fact]
    public void Similar_DuplicateCandidates_ListEachSuggestionOnce()
    {
        Assert.Equal("\n(Did you mean logs?)", Suggestions.Similar("lgs", ["logs", "logs", "list"]));
    }

    [Fact]
    public void Similar_CandidateOfOneCharacter_IsNeverSuggested()
    {
        Assert.Equal("", Suggestions.Similar("x", ["y", "z"]));
    }

    [Fact]
    public void Similar_AdjacentLettersSwapped_CountAsOneEdit()
    {
        Assert.Equal("\n(Did you mean status?)", Suggestions.Similar("stauts", ["status", "stop"]));
    }

    [Fact]
    public void Similar_WordFarFromEveryCandidate_GivesNoText()
    {
        Assert.Equal("", Suggestions.Similar("completely-different", ["add", "list", "logs"]));
    }

    [Fact]
    public void Similar_OptionWordAgainstBareLongFlagOfTwoCharacters_GivesNoText()
    {
        Assert.Equal("", Suggestions.Similar("--x", ["-x", "--"]));
    }

    [Fact]
    public void Similar_OptionWord_KeepsTheDoubleDashPrefixOnEachOfSeveralSuggestions()
    {
        Assert.Equal("\n(Did you mean one of --force, --forge?)", Suggestions.Similar("--forse", ["--forge", "--force"]));
    }
}
