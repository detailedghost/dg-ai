using Dg.Core.Abstractions;
using Dg.Core.Cli;
using Dg.Core.Output;
using Dg.Phone.Cli;
using Dg.Tests.Shared;

namespace Dg.Phone.Tests.Cli;

public sealed class PhoneProgramFixtureReplayTests
{
    public static TheoryData<string> Names() => HelpFixtures.Names("phone");

    [Fact]
    public void Fixtures_HoldBothWidthsAndBothStreamKinds()
    {
        var cases = HelpFixtures.All("phone");

        Assert.NotEmpty(cases);
        Assert.Contains(cases, item => item.StdoutColumns == 40);
        Assert.Contains(cases, item => item.StdoutColumns == 120);
        Assert.Contains(cases, item => item.Exit == 0 && item.Stdout.Length > 0);
        Assert.Contains(cases, item => item.Exit == 1 && item.Stderr.StartsWith("error: ", StringComparison.Ordinal));
        Assert.Equal(cases.Count, cases.Select(item => item.Name).Distinct(StringComparer.Ordinal).Count());
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Run_FixtureArgv_GivesTheBunStdoutStderrAndExitCode(string name)
    {
        var item = HelpFixtures.All("phone").Single(candidate => candidate.Name == name);
        using var rig = new PhoneHomeRig(database: false);
        using var stdout = new MemoryStream();
        using var stderr = new MemoryStream();
        var recorder = new RecordingVerb();
        var table = new PhoneVerbTable();
        table.Add("text", recorder);
        var program = new PhoneProgram(
            PhoneCommands.LoadTree,
            table,
            rig.Env,
            new TerminalWidths(item.StdoutColumns ?? 80, item.StderrColumns ?? 80),
            new OutputWriter(stdout),
            new OutputWriter(stderr),
            "9.9.9"
        );

        var exit = await program.RunAsync(item.Argv, TestContext.Current.CancellationToken);

        Assert.Equal(item.Stdout, System.Text.Encoding.UTF8.GetString(stdout.ToArray()));
        Assert.Equal(item.Stderr, System.Text.Encoding.UTF8.GetString(stderr.ToArray()));
        Assert.Equal(item.Exit, exit);
        Assert.Equal(0, recorder.Calls);
    }

    private sealed class RecordingVerb : IPhoneVerb
    {
        public int Calls { get; private set; }

        public ValueTask<int> RunAsync(PhoneRun run, CancellationToken ct)
        {
            Calls++;
            return ValueTask.FromResult(ExitCodes.NotNative);
        }
    }
}
