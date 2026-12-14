using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Credentials;
using Dg.Daemon.Http;

namespace Dg.Daemon.Tests.Http;

public sealed class JobCredentialsPendingStateTests
{
    private const string Config = """{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false,"grant":"svc-grant"}}}""";

    private static SessionRig Rig() => new() { JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes(Config)) };

    private static long Head(SessionRig rig, long id)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Host"] = rig.Loopback,
            ["X-Dg-Owner-Token"] = SessionRig.OwnerValue,
            ["Content-Type"] = "application/json",
        };
        rig.Send(new HttpRequestReceived(id, new DaemonRequest("POST", "/jobs/svc/credentials", headers, ReadOnlyMemory<byte>.Empty)));
        return id;
    }

    [Fact]
    public void Head_WaitsForTheBodyAndHoldsTheGrantPrefix()
    {
        var rig = Rig();

        var id = Head(rig, 11);

        Assert.Equal("svc-grant", rig.State.Http.Pending[id].CredentialPrefix);
        Assert.Contains(rig.EffectsOf<ReadBody>(), read => read.RequestId == id);
        Assert.Null(rig.AnswerTo(id));
    }

    [Fact]
    public void ClientAbort_AfterTheHead_DropsThePendingRequestAndItsPrefix()
    {
        var rig = Rig();
        var before = rig.State;
        var id = Head(rig, 11);

        rig.Send(new HttpClientAborted(id));

        Assert.Empty(rig.State.Http.Pending);
        Assert.True(StructuralComparer.AreEqual(before, rig.State));
        Assert.Null(rig.AnswerTo(id));
    }

    [Fact]
    public void ReadBodyFailure_AfterTheHead_AnswersInternalErrorAndDropsTheState()
    {
        var rig = Rig();
        var before = rig.State;
        var id = Head(rig, 11);
        var read = rig.EffectsOf<ReadBody>().Single(effect => effect.RequestId == id);

        rig.Send(new EffectFailed(read, "socket reset"));

        Assert.Equal(DaemonResponse.InternalError.Status, rig.AnswerTo(id)?.Status);
        Assert.Empty(rig.State.Http.Pending);
        Assert.True(StructuralComparer.AreEqual(before, rig.State));
    }

    [Fact]
    public void BodyRead_AfterTheHead_DispatchesWithThePrefixAndLeavesNoState()
    {
        var rig = Rig();
        var id = Head(rig, 11);

        rig.Send(HttpBodyRead.Bytes(id, Encoding.UTF8.GetBytes("""{"operation":"delete","name":"other/key"}""")));
        var denied = rig.AnswerTo(id);

        Assert.Equal(403, denied?.Status);
        Assert.Equal(CredentialsReplies.NotAllowed, SessionRig.Parse(denied!).GetProperty("error").GetString());
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void BodyRead_ForAnInPrefixName_AsksTheStoreInsteadOfRefusing()
    {
        var rig = Rig();
        var id = Head(rig, 11);

        rig.Send(HttpBodyRead.Bytes(id, Encoding.UTF8.GetBytes("""{"operation":"delete","name":"svc-grant/key"}""")));

        Assert.Null(rig.AnswerTo(id));
        Assert.Empty(rig.State.Http.Pending);
    }

    [Fact]
    public void ClientAbort_OneThousandTimes_LeavesTheStateTheSameSize()
    {
        var rig = Rig();
        var before = rig.State;

        for (var id = 1L; id <= 1000; id++)
        {
            Head(rig, id);
            rig.Send(new HttpClientAborted(id));
        }

        Assert.Empty(rig.State.Http.Pending);
        Assert.True(StructuralComparer.AreEqual(before, rig.State));
    }
}
