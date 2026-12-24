using Dg.Core.Json;
using Dg.Daemon.Serve;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Services;

public sealed class ServiceAutostartTests
{
    private const string Config = """
        {"jobs":{
          "alpha":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":true},
          "broken":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":true},
          "gamma":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":true},
          "off":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false},
          "invalid":{"continuous":true,"cwd":"/srv","enabled":true},
          "nightly":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true}
        }}
        """;

    private static ReducerHarness Rig() =>
        new(TestStates.Start()) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Config)) } };

    [Fact]
    public void ServicesAutostartRequested_StartsOnlyEnabledValidContinuousEntries()
    {
        var rig = Rig();

        rig.Send(new ServicesAutostartRequested());

        Assert.Equal(["alpha", "broken", "gamma"], rig.Effects.OfType<StartJobChild>().Select(start => start.Label).Order(StringComparer.Ordinal));
        Assert.Equal(3, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServicesAutostartRequested_AfterAStopWasRequested_StartsNothing()
    {
        var rig = Rig();
        rig.Send(new ShutdownRequested("SIGTERM"));

        rig.Send(new ServicesAutostartRequested());

        Assert.Empty(rig.Effects.OfType<StartJobChild>());
        Assert.Equal(0, rig.State.Services.RunningCount);
    }

    [Fact]
    public void ServiceStartFailed_OneEntryFailsItsPreflight_OthersKeepRunningAndTheFailureIsLogged()
    {
        var rig = Rig();
        rig.Send(new ServicesAutostartRequested());
        var broken = rig.Effects.OfType<StartJobChild>().Single(start => start.Label == "broken");

        rig.Send(new ServiceStartFailed("broken", broken.RunId, "cwd does not exist: /srv"));

        Assert.Equal(2, rig.State.Services.RunningCount);
        Assert.Equal(ServiceRunState.Running, rig.State.Services.Get("alpha")!.State);
        Assert.Equal(ServiceRunState.Running, rig.State.Services.Get("gamma")!.State);
        Assert.Contains(rig.Effects.OfType<WriteLog>(), line => line.Level == DaemonLogLevel.Warn && line.Text == "service broken not autostarted: cwd does not exist: /srv");
    }

    [Fact]
    public void ServiceStartFailed_ForAnEarlierRun_ChangesNothing()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("alpha"));
        var start = rig.Effects.OfType<StartJobChild>().Single();

        rig.Send(new ServiceStartFailed("alpha", start.RunId - 1, "late"));

        Assert.Equal(ServiceRunState.Running, rig.State.Services.Get("alpha")!.State);
    }
}
