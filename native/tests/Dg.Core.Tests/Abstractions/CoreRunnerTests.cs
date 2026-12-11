using Dg.Core.Abstractions;

namespace Dg.Core.Tests.Abstractions;

public sealed class CoreRunnerTests
{
    private sealed class FakeRunner(int exit) : ICoreRunner
    {
        public List<string[]> Calls { get; } = [];

        public int Run(string[] argv)
        {
            Calls.Add(argv);
            return exit;
        }
    }

    [Fact]
    public void Run_FakeRunner_ReceivesTheArgvAndReturnsItsExit()
    {
        var runner = new FakeRunner(78);

        var exit = runner.Run(["daemon", "__prestart"]);

        Assert.Equal(78, exit);
        Assert.Equal(["daemon", "__prestart"], Assert.Single(runner.Calls));
    }

    [Fact]
    public void FromChild_RunnerThatReturnsMinusOne_NeverReachesNotNative()
    {
        ICoreRunner runner = new FakeRunner(-1);

        var exit = ExitCodes.FromChild(runner.Run(["daemon", "__prestart"]));

        Assert.NotEqual(ExitCodes.NotNative, exit);
        Assert.Equal(1, exit);
    }

    [Fact]
    public void FromChild_EveryCodeInsideTheChildRange_IsNeverNotNative()
    {
        for (var code = 0; code <= 255; code++)
            Assert.NotEqual(ExitCodes.NotNative, ExitCodes.FromChild(code));
    }
}
