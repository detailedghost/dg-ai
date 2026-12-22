using Dg.Tests.Shared;
using Dg.Core.Cli;

namespace Dg.Daemon.Tests.Commands;

public sealed class DaemonProgramFixtureReplayTests
{
    public static TheoryData<string> Names() => HelpFixtures.Names();

    [Fact]
    public void Fixtures_HoldTheThreeWidthsAndBothStreamsKinds()
    {
        var cases = HelpFixtures.All();

        Assert.NotEmpty(cases);
        Assert.Contains(cases, item => item.StdoutColumns == 40);
        Assert.Contains(cases, item => item.StdoutColumns == 120);
        Assert.Contains(cases, item => item.StdoutColumns is null && item.Exit == 0 && item.Stdout.Length > 0);
        Assert.Contains(cases, item => item.Exit == 1 && item.Stderr.StartsWith("error: ", StringComparison.Ordinal));
        Assert.Equal(cases.Count, cases.Select(item => item.Name).Distinct(StringComparer.Ordinal).Count());
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Run_FixtureArgv_GivesTheBunStdoutStderrAndExitCode(string name)
    {
        var item = HelpFixtures.All().Single(candidate => candidate.Name == name);
        using var rig = new ProgramRig();
        var widths = new TerminalWidths(item.StdoutColumns ?? 80, item.StderrColumns ?? 80);

        var exit = await rig.RunAsync(item.Argv, widths);

        Assert.Equal(item.Stdout, rig.Stdout);
        Assert.Equal(item.Stderr, rig.Stderr);
        Assert.Equal(item.Exit, exit);
        Assert.All(rig.Handlers.Values, handler => Assert.Empty(handler.Calls));
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Run_FixtureArgvInAHomeWithNoStampAndALegacyPath_GivesTheSameBytes(string name)
    {
        var item = HelpFixtures.All().Single(candidate => candidate.Name == name);
        using var rig = new ProgramRig();
        rig.LegacyPresent();
        var widths = new TerminalWidths(item.StdoutColumns ?? 80, item.StderrColumns ?? 80);

        var exit = await rig.RunAsync(item.Argv, widths);

        Assert.Equal(item.Stdout, rig.Stdout);
        Assert.Equal(item.Stderr, rig.Stderr);
        Assert.Equal(item.Exit, exit);
    }
}
