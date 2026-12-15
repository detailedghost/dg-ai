using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon.Tests.Commands.Cli;

public sealed class HelpFormatterTests
{
    private static string Help(string[] path, int width = 80) =>
        HelpFormatter.Format(DaemonCommandTree.Load().Find(path) ?? throw new InvalidOperationException(string.Join(' ', path)), width);

    [Fact]
    public void Format_VerbWithRequiredArgument_StartsWithTheUsageLineOfItsFullPath()
    {
        Assert.StartsWith("Usage: dg daemon job logs [options] <name>\n\nprint the last lines of the job log\n\n", Help(["job", "logs"]));
    }

    [Fact]
    public void Format_Group_ListsTheImplicitHelpCommandLast()
    {
        var help = Help(["job"]);

        Assert.StartsWith("Usage: dg daemon job [options] [command]\n\n", help);
        Assert.EndsWith("  help [command]              display help for command\n", help);
    }

    [Fact]
    public void Format_AutostartGroup_StartsWithItsUsageLine()
    {
        Assert.StartsWith("Usage: dg daemon autostart [options] [command]\n", Help(["autostart"]));
    }

    [Fact]
    public void Format_OptionWithDefault_PrintsTheDefaultInParentheses()
    {
        Assert.Contains("  -n, --lines <n>  how many lines to print (default: \"40\")\n", Help(["job", "logs"]));
    }

    [Fact]
    public void Format_ArgumentWithChoices_PrintsTheChoicesInTheArgumentsTable()
    {
        Assert.Contains("Arguments:\n  shell       bash, zsh or fish (choices: \"bash\", \"zsh\", \"fish\")\n", Help(["completion"]));
    }

    [Fact]
    public void Format_EndsWithOneLineFeedAndHoldsNoCarriageReturn()
    {
        var help = Help([]);

        Assert.EndsWith("\n", help);
        Assert.False(help.EndsWith("\n\n", StringComparison.Ordinal));
        Assert.DoesNotContain('\r', help);
    }

    [Fact]
    public void Format_LongDescriptionInTheCommandsTable_WrapsAtTheWidthAndKeepsTheColumn()
    {
        var help = Help(["job"], 80);

        Assert.Contains(
            "  add [options] [command...]  add a job from a repository URL, a local file or\n"
                + "                              folder, or a command: continuous, on a cron\n"
                + "                              schedule, or at an interval\n",
            help
        );
    }

    [Fact]
    public void Format_WideTerminal_DoesNotWrapTheSameDescription()
    {
        var help = Help(["job"], 200);

        Assert.Contains(
            "  add [options] [command...]  add a job from a repository URL, a local file or folder, or a command: continuous, on a cron schedule, or at an interval\n",
            help
        );
    }

    [Fact]
    public void Format_NarrowTerminal_WrapsTheProgramDescription()
    {
        Assert.StartsWith(
            "Usage: dg daemon [options] [command]\n\nLoopback HTTP+WebSocket daemon hosting\nmany chat sessions for dg:start.\n\n",
            Help([], 40)
        );
    }

    private static IEnumerable<string[]> AllPaths(CommandNode node, string[] prefix)
    {
        yield return prefix;
        foreach (var child in node.Commands)
            foreach (var path in AllPaths(child, [.. prefix, child.Name]))
                yield return path;
    }

    public static TheoryData<int> Widths() => new() { 40, 80, 120 };

    [Theory]
    [MemberData(nameof(Widths))]
    public void Format_EveryNodeAtEveryWidth_StartsWithUsageEndsWithOneLineFeedAndHoldsNoCarriageReturn(int width)
    {
        var root = DaemonCommandTree.Load();

        foreach (var path in AllPaths(root, []).Where(path => root.Find(path) is not null))
        {
            var help = HelpFormatter.Format(root.Find(path)!, width);

            Assert.StartsWith("Usage: dg daemon", help);
            Assert.EndsWith("\n", help);
            Assert.False(help.EndsWith("\n\n", StringComparison.Ordinal), string.Join(' ', path));
            Assert.DoesNotContain('\r', help);
        }
    }

    [Fact]
    public void Format_RepeatableOption_PrintsItsFlagWithTheValueName()
    {
        Assert.Contains("--env <NAME>", Help(["job", "add"]));
    }

    [Fact]
    public void Format_NodeWithNoOptions_StillListsTheHelpOption()
    {
        Assert.Contains("  -h, --help", Help(["status"]));
    }

    [Fact]
    public void Format_SameNodeAndWidth_IsDeterministic()
    {
        Assert.Equal(Help(["job"], 60), Help(["job"], 60));
    }

    [Fact]
    public void Format_NarrowerWidth_NeverShortensTheTextOnlyRewraps()
    {
        var wide = Help(["job"], 200).Split(['\n', ' '], StringSplitOptions.RemoveEmptyEntries);
        var narrow = Help(["job"], 40).Split(['\n', ' '], StringSplitOptions.RemoveEmptyEntries);

        Assert.Equal(wide, narrow);
    }
}
