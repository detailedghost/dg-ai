using Dg.Core.Json;
using Dg.Daemon.Credentials;

namespace Dg.Daemon.Tests.Http;

public sealed class JobRoutesTests
{
    private const string Config = """{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false},"nightly":{"every":"1h","argv":["run"],"cwd":"/srv","enabled":false}}}""";

    private const string ExtensionOrigin = "chrome-extension://gnjpjelfpbmfphhloebocaafhkfmflhd";

    private static SessionRig Rig() => new() { JobsConfig = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Config)) };

    [Fact]
    public void Get_WithoutTheOwnerToken_IsRefusedWithTheBun403()
    {
        var answer = Rig().Get("/jobs", owner: false);

        Assert.Equal(403, answer.Status);
        Assert.Equal("refused", SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
    }

    [Fact]
    public void Post_WithoutTheOwnerToken_IsRefusedBeforeAnyJobLookup()
    {
        var answer = Rig().Request("POST", "/jobs/nope/start", owner: false);

        Assert.Equal(403, answer.Status);
        Assert.Equal("refused", SessionRig.Text(answer));
    }

    [Fact]
    public void Get_WithAForeignOrigin_IsRefusedAsNotTheExtension()
    {
        var answer = Rig().Request("GET", "/jobs", headers: new Dictionary<string, string> { ["Origin"] = "https://evil.example" }, owner: true);

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: requires the DeeGee extension Origin", SessionRig.Text(answer));
    }

    [Theory]
    [InlineData("GET", "/jobs")]
    [InlineData("POST", "/jobs/svc/start")]
    [InlineData("POST", "/jobs/svc/stop")]
    public void Request_WithThePinnedExtensionOriginAndNoOwnerToken_IsRefused(string method, string path)
    {
        var rig = Rig();
        rig.PinnedOrigin = ExtensionOrigin;

        var answer = rig.Request(method, path, headers: new Dictionary<string, string> { ["Origin"] = ExtensionOrigin }, owner: false);

        Assert.Equal(403, answer.Status);
        Assert.Equal("refused", SessionRig.Text(answer));
    }

    [Fact]
    public void Get_WithTheExtensionOriginAndTheOwnerToken_Passes()
    {
        var answer = Rig().Request("GET", "/jobs", headers: new Dictionary<string, string> { ["Origin"] = ExtensionOrigin }, owner: true);

        Assert.Equal(200, answer.Status);
    }

    [Fact]
    public void Get_WithTheOwnerToken_AnswersTheInstanceIdAndOneStatusRowForEachDeclaredJob()
    {
        var body = SessionRig.Parse(Rig().Get("/jobs"));

        Assert.Equal("instance-1", body.GetProperty("instanceId").GetString());
        var rows = body.GetProperty("jobs").EnumerateArray().ToList();
        Assert.Equal(["nightly", "svc"], rows.Select(row => row.GetProperty("label").GetString()!).Order(StringComparer.Ordinal));
        var svc = rows.Single(row => row.GetProperty("label").GetString() == "svc");
        Assert.Equal("stopped", svc.GetProperty("state").GetString());
        Assert.Equal(System.Text.Json.JsonValueKind.Null, svc.GetProperty("pid").ValueKind);
    }

    [Theory]
    [InlineData("start")]
    [InlineData("stop")]
    public void Post_UnknownJob_Answers404WithTheBunText(string verb)
    {
        var answer = Rig().Request("POST", $"/jobs/nope/{verb}", owner: true);

        Assert.Equal(404, answer.Status);
        Assert.Equal("no job named \"nope\"", SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
    }

    [Theory]
    [InlineData("GET", "/jobs/%E0%A4%A/start")]
    [InlineData("POST", "/jobs/%E0%A4%A/start")]
    [InlineData("POST", "/jobs/svc/%zz")]
    public void AnyMethod_PathWithABadPercentEscape_Answers400MalformedServicePath(string method, string path)
    {
        var answer = Rig().Request(method, path, owner: true);

        Assert.Equal(400, answer.Status);
        Assert.Equal("malformed service path", SessionRig.Text(answer));
        Assert.True(answer.NoSniff);
    }

    [Theory]
    [InlineData("GET", "/jobs/svc/start")]
    [InlineData("POST", "/jobs/svc")]
    [InlineData("POST", "/jobs/svc/restart")]
    [InlineData("POST", "/jobs/svc/start/extra")]
    [InlineData("GET", "/jobs/credentials")]
    public void Request_NotAJobAction_Answers404NotFound(string method, string path)
    {
        var answer = Rig().Request(method, path, owner: true);

        Assert.Equal(404, answer.Status);
        Assert.Equal("not found", SessionRig.Text(answer));
    }

    [Fact]
    public void Post_Stop_OfADeclaredButIdleService_AnswersItsStoppedStatus()
    {
        var answer = Rig().Request("POST", "/jobs/svc/stop", owner: true);

        Assert.Equal(200, answer.Status);
        Assert.Equal("stopped", SessionRig.Parse(answer).GetProperty("state").GetString());
    }

    public static TheoryData<string> FailingStoreEffects => ["summaries", "ensure", "check"];

    private static IDaemonEffect FailingEffect(string which)
    {
        var entry = Dg.Daemon.Tests.Jobs.JobEntries.Scheduled(every: "1h");
        return which switch
        {
            "summaries" => new Dg.Daemon.Store.ReadJobSummaries { RequestId = 9 },
            "ensure" => new Dg.Daemon.Store.EnsureJobRow(
                Dg.Daemon.Jobs.JobsReducer.SyncOf(entry, TestStates.Epoch, TimeZoneInfo.Utc),
                TestStates.Epoch
            )
            {
                RequestId = 9,
            },
            _ => new Dg.Daemon.Jobs.CheckJobCredentials(9, entry),
        };
    }

    [Theory]
    [MemberData(nameof(FailingStoreEffects))]
    public void JobEffectFailed_IsTakenByTheJobReducersAndNotTheHttpCatchAll(string which)
    {
        var failed = new Dg.Daemon.Runtime.EffectFailed(FailingEffect(which), "database is locked");

        Assert.True(Dg.Daemon.Jobs.JobRoutes.Handles(failed));
        Assert.True(Dg.Daemon.Jobs.JobsReducer.Handles(failed));
    }

    [Theory]
    [MemberData(nameof(FailingStoreEffects))]
    public void JobRoutesReduce_EffectFailed_AnswersExactlyOne500WithTheRequestIdAndLeavesNoRunRecorded(string which)
    {
        var start = TestStates.Start();

        var reduced = Dg.Daemon.Jobs.JobRoutes.Reduce(start, new Dg.Daemon.Runtime.EffectFailed(FailingEffect(which), "database is locked"), TestStates.Facts());

        var answer = Assert.Single(reduced.Effects.OfType<Respond>());
        Assert.Equal(9, answer.RequestId);
        Assert.Equal(500, answer.Response.Status);
        Assert.Equal("internal error", SessionRig.Text(answer.Response));
        Assert.True(answer.Response.NoSniff);
        Assert.Same(start, reduced.State);
        Assert.Empty(reduced.State.Jobs.Runs);
        Assert.DoesNotContain(reduced.Effects, effect => effect is Dg.Daemon.Runtime.StartJobChild);
    }

    [Theory]
    [MemberData(nameof(FailingStoreEffects))]
    public void JobEffectFailed_AnswersTheBun500InternalErrorWithoutTheReason(string which)
    {
        var effect = FailingEffect(which);
        var start = TestStates.Start();

        var reduced = Dg.Daemon.State.RootReducer.Reduce(start, new Dg.Daemon.Runtime.EffectFailed(effect, "database is locked"), TestStates.Facts());

        var answer = Assert.Single(reduced.Effects.OfType<Respond>());
        Assert.Equal(9, answer.RequestId);
        Assert.Equal(500, answer.Response.Status);
        Assert.Equal("internal error", SessionRig.Text(answer.Response));
        Assert.True(answer.Response.NoSniff);
        var log = Assert.Single(reduced.Effects.OfType<Dg.Daemon.Runtime.WriteLog>());
        Assert.Equal(Dg.Daemon.Runtime.DaemonLogLevel.Error, log.Level);
        Assert.Equal("unhandled request error: database is locked", log.Text);
        Assert.Same(start.Jobs, reduced.State.Jobs);
        Assert.Same(start.Dispatch, reduced.State.Dispatch);
    }
}
