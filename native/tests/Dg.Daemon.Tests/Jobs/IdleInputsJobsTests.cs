using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Services;
using Dg.Daemon.Sessions;

namespace Dg.Daemon.Tests.Jobs;

public sealed class IdleInputsJobsTests
{
    private static MessageFacts Facts(string config) =>
        new(TestStates.Epoch) { JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes(config)) };

    [Fact]
    public void Of_EnabledScheduledJob_CountsInTheJobsInputAndIsNotIdle()
    {
        var facts = Facts("""{"jobs":{"nightly":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true},"off":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":false},"svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":true}}}""");

        var inputs = IdleInputs.Of(TestStates.Start(), facts);

        Assert.Equal(1, inputs.Jobs);
        Assert.False(inputs.IsIdle);
    }

    [Fact]
    public void Of_OnlyDisabledJobs_IsIdle()
    {
        var facts = Facts("""{"jobs":{"off":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":false}}}""");

        Assert.True(IdleInputs.Of(TestStates.Start(), facts).IsIdle);
    }

    [Fact]
    public void Of_RunningService_CountsInTheServicesInputAndIsNotIdle()
    {
        var rig = new ReducerHarness(TestStates.Start())
        {
            Facts = Facts("""{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":true}}}"""),
        };
        rig.Send(new ServiceStartRequested("svc"));

        var inputs = IdleInputs.Of(rig.State, rig.Facts);

        Assert.Equal(1, inputs.Services);
        Assert.False(inputs.IsIdle);
    }
}
