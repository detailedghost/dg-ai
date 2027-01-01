using Dg.Core.Cli;

namespace Dg.Core.Tests.Cli;

public sealed class CliParserTwoVerbTests
{
    private static CommandNode Leaf(string name, string parent, params CommandArgument[] arguments) =>
        new(name, parent + " " + name, [], name + " verb", false, arguments, [], []);

    private static readonly CommandNode Tree = new(
        "tool",
        "tool",
        [],
        "A tool",
        false,
        [],
        [],
        [Leaf("send", "tool", new CommandArgument("target", true, false)), Leaf("read", "tool")]
    );

    [Fact]
    public void Parse_TwoVerbTree_MatchesEachVerbByName()
    {
        var send = Assert.IsType<CliResult.Matched>(CliParser.Parse(Tree, ["send", "alice"]));
        var read = Assert.IsType<CliResult.Matched>(CliParser.Parse(Tree, ["read"]));

        Assert.Equal(["send"], send.Path);
        Assert.Equal(["alice"], send.Arguments);
        Assert.Equal(["read"], read.Path);
    }

    [Fact]
    public void Format_TwoVerbTree_ListsBothVerbs()
    {
        var text = HelpFormatter.Format(Tree, 80);

        Assert.Contains("send", text);
        Assert.Contains("read", text);
    }
}
