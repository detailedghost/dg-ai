namespace Dg.Daemon.Tests.Serve;

public sealed class ServeReducerClaimFailureTests
{
    [Fact]
    public void Reduce_WriteActiveDaemonFails_FailsTheServeAndStartsTheShutdown()
    {
        var harness = new ReducerHarness(TestStates.Start(instanceId: "instance-1"));
        harness.Send(new Started());
        var write = Assert.Single(harness.Effects.OfType<WriteActiveDaemon>());

        harness.Send(new EffectFailed(write, "held"));

        Assert.Contains(new FailServe(1), harness.Effects);
        Assert.Contains(new RemoveActiveDaemon("instance-1"), harness.Effects);
        Assert.Equal(ShutdownStage.RemoveActiveDaemon, harness.State.Shutdown.Stage);
    }
}
