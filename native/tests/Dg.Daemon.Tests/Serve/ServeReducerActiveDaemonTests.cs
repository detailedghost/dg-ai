using Dg.Daemon.Gate;

namespace Dg.Daemon.Tests.Serve;

public sealed class ServeReducerActiveDaemonTests
{
    [Fact]
    public void Started_EmitsOneWriteActiveDaemonWithThePidPortInstanceAndVersion()
    {
        var harness = new ReducerHarness(TestStates.Start(port: 4100, instanceId: "instance-1"));

        harness.Send(new Started());

        var write = Assert.Single(harness.Effects.OfType<WriteActiveDaemon>());
        Assert.Equal(Environment.ProcessId, write.Record.Pid);
        Assert.Equal(4100, write.Record.Port);
        Assert.Equal("instance-1", write.Record.InstanceId);
        Assert.Equal(DaemonBuild.PackageVersion, write.Record.Version);
    }

    [Fact]
    public void Shutdown_FirstStageWithAnEffect_RemovesTheRecordBeforeThePidFile()
    {
        var harness = new ReducerHarness(TestStates.Start(instanceId: "instance-1"));

        harness.Send(new ShutdownRequested("SIGTERM"));
        harness.Send(new ShutdownStageDone(ShutdownStage.RemoveActiveDaemon));

        Assert.Equal(
            [typeof(ForgetRun), typeof(RemoveActiveDaemon), typeof(RemoveOwnPidFile)],
            harness.Effects.Select(effect => effect.GetType()).ToArray()
        );
        Assert.Equal(new RemoveActiveDaemon("instance-1"), harness.Effects[1]);
    }

    [Fact]
    public void Shutdown_RemoveActiveDaemonFails_StillAdvancesToTheNextStage()
    {
        var harness = new ReducerHarness(TestStates.Start(instanceId: "instance-1"));
        harness.Send(new ShutdownRequested("SIGTERM"));
        var removal = Assert.Single(harness.Effects.OfType<RemoveActiveDaemon>());

        harness.Send(new EffectFailed(removal, "locked"));

        Assert.Equal(ShutdownStage.RemovePidFile, harness.State.Shutdown.Stage);
    }
}
