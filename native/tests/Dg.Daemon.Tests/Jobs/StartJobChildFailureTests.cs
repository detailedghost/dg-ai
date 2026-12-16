using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;
using Dg.Daemon.Store;

namespace Dg.Daemon.Tests.Jobs;

public sealed class StartJobChildFailureTests
{
    private const string Config = """{"jobs":{"nightly":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":true},"svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false}}}""";

    private static ReducerHarness Rig() =>
        new(TestStates.Start()) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes(Config)) } };

    [Fact]
    public void EffectFailed_StartJobChildOfAService_AnswersThePendingStartAndRetriesAfterTheBackoff()
    {
        var rig = Rig();
        rig.Send(new ServiceStartRequested("svc") { RequestId = 7 });
        var first = rig.Effects.OfType<StartJobChild>().Single();

        rig.Send(new EffectFailed(first, "spawn threw"));

        var entry = rig.State.Services.Get("svc")!;
        Assert.Equal(ServiceRunState.Backoff, entry.State);
        Assert.Null(entry.StartRequest);
        Assert.Equal(200, Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == 7).Response.Status);
        rig.Send(new TimerFired(entry.BackoffKey));
        Assert.Equal(2, rig.Effects.OfType<StartJobChild>().Count());
    }

    [Fact]
    public void EffectFailed_StartJobChildOfAScheduledRun_ReleasesTheEntrySoTheNextRunStarts()
    {
        var rig = Rig();
        rig.Send(new JobRunRequested("nightly", "id-1"));
        var first = rig.Effects.OfType<StartJobChild>().Single();

        rig.Send(new EffectFailed(first, "preflight threw"));

        Assert.False(rig.State.Jobs.IsRunning("nightly"));
        Assert.Equal("preflight threw", Assert.Single(rig.Effects.OfType<RecordJobRun>()).Error);
        rig.Send(new JobRunRequested("nightly", "id-2"));
        Assert.Equal(2, rig.Effects.OfType<StartJobChild>().Count());
        Assert.True(rig.State.Jobs.IsRunning("nightly"));
    }
}
