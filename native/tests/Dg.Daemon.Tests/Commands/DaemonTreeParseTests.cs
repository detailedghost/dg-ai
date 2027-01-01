using Dg.Core.Cli;
using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon.Tests.Commands;

public sealed class DaemonTreeParseTests
{
    [Fact]
    public void Parse_EveryVerbOfTheTree_MatchesItsValidArgvAtItsOwnPath()
    {
        var root = DaemonCommandTree.Load();
        foreach (var (path, tail) in ProgramRig.ValidArgv)
        {
            string[] argv = [.. path.Split(' '), .. tail];

            var parsed = Assert.IsType<CliResult.Matched>(CliParser.Parse(root, argv));

            Assert.Equal(path.Split(' '), parsed.Path);
        }
    }
}
