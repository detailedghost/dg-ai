using Dg.Core.Cli;

namespace Dg.Core.Tests.Cli;

public sealed class CliParserVariadicTests
{
    private static CommandNode Leaf(string name, IReadOnlyList<CommandArgument>? arguments = null, IReadOnlyList<CommandOption>? options = null) =>
        new(name, "tool " + name, [], name + " verb", false, arguments ?? [], options ?? [], []);

    private static readonly CommandOption Hook = new("--on-message", "command", ValueName: "argv...");

    private static readonly CommandOption Flag = new("--ensure", "flag");

    private static readonly CommandNode Tree = new(
        "tool",
        "tool",
        [],
        "A tool",
        false,
        [],
        [],
        [
            Leaf("open", options: [Hook, Flag]),
            new CommandNode(
                "contacts",
                "tool contacts",
                [],
                "list contacts",
                false,
                [],
                [],
                [Leaf("rename", [new CommandArgument("old", true, false)])],
                HasAction: true
            ),
            Leaf("accept", [new CommandArgument("card", false, false, Description: "the card", Default: "-")]),
        ]
    );

    private static CliResult.Matched Matched(params string[] argv) => Assert.IsType<CliResult.Matched>(CliParser.Parse(Tree, argv));

    [Fact]
    public void Parse_VariadicOption_CollectsPlainWordsUntilTheNextOption()
    {
        var parsed = Matched("open", "--on-message", "run", "one", "two", "--ensure");

        Assert.Equal(["run", "one", "two"], Assert.IsAssignableFrom<IReadOnlyList<string>>(parsed.Options["onMessage"].Value));
        Assert.True((bool)parsed.Options["ensure"].Value);
        Assert.Empty(parsed.Arguments);
    }

    [Fact]
    public void Parse_VariadicOption_StopsCollectingAtTheDoubleDash()
    {
        var error = Assert.IsType<CliResult.UsageError>(CliParser.Parse(Tree, ["open", "--on-message", "run", "--", "rest"]));

        Assert.Equal("error: too many arguments for 'open'. Expected 0 arguments but got 1: rest.", error.Message);
    }

    [Fact]
    public void Parse_VariadicOptionWithEquals_TakesOnlyThatValue()
    {
        var parsed = Matched("open", "--on-message=run");

        Assert.Equal(["run"], Assert.IsAssignableFrom<IReadOnlyList<string>>(parsed.Options["onMessage"].Value));
    }

    [Fact]
    public void Parse_VariadicOptionRepeated_JoinsTheValues()
    {
        var parsed = Matched("open", "--on-message", "a", "--ensure", "--on-message", "b");

        Assert.Equal(["a", "b"], Assert.IsAssignableFrom<IReadOnlyList<string>>(parsed.Options["onMessage"].Value));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public void Parse_ManyValues_AllocatesInStepWithTheirCount(bool repeated)
    {
        string[] values = [.. Enumerable.Repeat("v", 20_000)];
        string[] argv = ["open", .. repeated ? values.Select(value => $"--on-message={value}") : ["--on-message", .. values]];
        var before = GC.GetAllocatedBytesForCurrentThread();

        var parsed = Matched(argv);

        Assert.InRange(GC.GetAllocatedBytesForCurrentThread() - before, 0, 16 * 1024 * 1024);
        Assert.Equal(values, Assert.IsAssignableFrom<IReadOnlyList<string>>(parsed.Options["onMessage"].Value));
    }

    [Fact]
    public void Parse_VariadicOptionWithNoValue_IsAUsageError()
    {
        var error = Assert.IsType<CliResult.UsageError>(CliParser.Parse(Tree, ["open", "--on-message"]));

        Assert.Equal("error: option '--on-message <argv...>' argument missing", error.Message);
    }

    [Fact]
    public void Parse_GroupWithAnAction_RunsTheActionWhenNoVerbFollows()
    {
        var parsed = Matched("contacts");

        Assert.Equal(["contacts"], parsed.Path);
    }

    [Fact]
    public void Parse_GroupWithAnAction_StillDispatchesItsSubcommands()
    {
        var parsed = Matched("contacts", "rename", "x");

        Assert.Equal(["contacts", "rename"], parsed.Path);
        Assert.Equal(["x"], parsed.Arguments);
    }

    [Fact]
    public void Parse_GroupWithAnAction_ReportsExcessArgumentsNotAnUnknownCommand()
    {
        var error = Assert.IsType<CliResult.UsageError>(CliParser.Parse(Tree, ["contacts", "nosuch"]));

        Assert.Equal("error: too many arguments for 'contacts'. Expected 0 arguments but got 1: nosuch.", error.Message);
    }

    [Fact]
    public void Format_ArgumentWithADefault_ShowsTheDefaultAfterTheDescription()
    {
        var text = HelpFormatter.Format(Tree.Find(["accept"])!, 80);

        Assert.Contains("the card (default: \"-\")", text);
    }

    [Fact]
    public void Parse_OptionOfAnAncestor_StaysInTheMatchedOptions()
    {
        var root = Tree with { Options = [new CommandOption("--session", "id", ValueName: "id")] };

        var parsed = Assert.IsType<CliResult.Matched>(CliParser.Parse(root, ["open", "--session", "s1", "--ensure"]));

        Assert.Equal("s1", parsed.Options["session"].Value);
        Assert.True((bool)parsed.Options["ensure"].Value);
    }

    [Fact]
    public void Parse_VariadicOption_CollectsANegativeNumberLikeCommander()
    {
        var parsed = Matched("open", "--on-message", "run", "-5", "two");

        Assert.Equal(["run", "-5", "two"], Assert.IsAssignableFrom<IReadOnlyList<string>>(parsed.Options["onMessage"].Value));
    }

    [Fact]
    public void Parse_VariadicOption_StopsAtAnUnknownDashWord()
    {
        var error = Assert.IsType<CliResult.UsageError>(CliParser.Parse(Tree, ["open", "--on-message", "run", "-x"]));

        Assert.Equal("error: unknown option '-x'", error.Message);
    }
}
