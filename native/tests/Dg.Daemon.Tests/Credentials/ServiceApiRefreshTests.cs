using System.Text;
using System.Text.Json.Nodes;
using Dg.Core.Json;
using Dg.Daemon.Credentials;
using Dg.Daemon.Tests.Jobs;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed class ServiceApiRefreshTests : IDisposable
{
    private const string Path = "/service-api/v1/credentials";
    private const string Config = """
        {"jobs":{
          "svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false,"grant":"a","credentials":["x"]},
          "other":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false,"grant":"b","credentials":["x"]},
          "bad":{"continuous":true,"cwd":"/srv","grant":"a"}
        }}
        """;

    private readonly CredentialsCliRig _rig = new();
    private readonly string _token;

    public ServiceApiRefreshTests()
    {
        _rig.Set("a/x", "fixture-value-a-x-31f9", new JsonObject());
        _rig.Call("grant", new JsonObject { ["prefix"] = "a" });
        _token = File.ReadAllText(System.IO.Path.Combine(_rig.GrantsDir, "a.token")).Trim();
        _rig.Rig.JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes(Config));
    }

    public void Dispose()
    {
        _rig.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private DaemonResponse Refresh(JsonObject body) =>
        _rig.Rig.Request(
            "POST",
            Path,
            body.ToJsonString(),
            new Dictionary<string, string>
            {
                ["Content-Type"] = "application/json",
                ["X-Dg-Grant-Prefix"] = "a",
                ["X-Dg-Grant-Token"] = _token,
            }
        );

    private static JsonObject Body(string? name = "a/x", string? job = "svc", params (string Key, string Value)[] extra)
    {
        var body = new JsonObject { ["operation"] = "refresh" };
        if (name is not null)
            body["name"] = name;
        if (job is not null)
            body["job"] = job;
        foreach (var (key, value) in extra)
            body[key] = value;
        return body;
    }

    private static void AssertRefusal(DaemonResponse answer, int status, string error)
    {
        Assert.Equal(status, answer.Status);
        var body = SessionRig.Parse(answer);
        Assert.False(body.GetProperty("ok").GetBoolean());
        Assert.Equal(error, body.GetProperty("error").GetString());
    }

    [Fact]
    public void Refresh_NameNotAString_Answers400()
    {
        AssertRefusal(Refresh(Body(name: null)), 400, "\"name\" must be a string");
    }

    [Fact]
    public void Refresh_JobNotAString_Answers400()
    {
        AssertRefusal(Refresh(Body(job: null)), 400, "\"job\" must be a string");
    }

    [Fact]
    public void Refresh_StrayBodyKey_Answers400NamingAKnownKeyAndHidingAnUnknownOne()
    {
        AssertRefusal(Refresh(Body(extra: ("value", "x"))), 400, "request body key \"value\" is not supported");
        AssertRefusal(Refresh(Body(extra: ("surprise", "x"))), 400, "request body key \"other\" is not supported");
    }

    [Fact]
    public void Refresh_NameOutsideTheGrantPrefix_Answers403()
    {
        AssertRefusal(Refresh(Body(name: "b/x")), 403, CredentialsReplies.NotAllowed);
    }

    [Theory]
    [InlineData("no-such-job")]
    [InlineData("other")]
    [InlineData("bad")]
    public void Refresh_JobNotInTheTableWithAnotherGrantOrNotValid_Answers403(string job)
    {
        AssertRefusal(Refresh(Body(job: job)), 403, CredentialsReplies.NotAllowed);
    }

    [Fact]
    public void Refresh_CredentialWithNoRecordedSource_Answers409WithTheBunTextAndStartsNoWindow()
    {
        var first = Refresh(Body());
        var second = Refresh(Body());

        AssertRefusal(first, 409, "credential \"a/x\" has no source — run dg job setup svc");
        AssertRefusal(second, 409, "credential \"a/x\" has no source — run dg job setup svc");
    }

    [Fact]
    public void Refresh_WithAnUnreadableJobsTable_Answers500WithTheBunTextAndLogsTheErrorName()
    {
        _rig.Rig.JobsConfigUnreadable = true;
        _rig.Rig.Clear();

        var answer = Refresh(Body());

        AssertRefusal(answer, 500, CredentialsReplies.JobsTableUnreadable);
        Assert.Contains(
            _rig.Rig.EffectsOf<WriteLog>(),
            log => log.Level == DaemonLogLevel.Error && log.Text == "service API refresh could not read the jobs table: Error"
        );
    }

    [Fact]
    public void Refresh_WithAnUnreadableJobsTable_StillRefusesANameOutsideTheGrantPrefixFirst()
    {
        _rig.Rig.JobsConfigUnreadable = true;

        AssertRefusal(Refresh(Body(name: "b/x")), 403, CredentialsReplies.NotAllowed);
    }

    [Fact]
    public void RefreshFetched_TimeoutKind_Answers502WithTheBunTimeoutText()
    {
        var fetched = new Dg.Daemon.Jobs.RefreshFetched(1, "a/x", "svc", null, Dg.Daemon.Jobs.SecretFetchResult.Fail(Dg.Daemon.Jobs.SecretFetchKind.Timeout, "timed out after 30 s"));

        var reduced = ServiceRefresh.Reduce(TestStates.Start(), fetched, new MessageFacts(TestStates.Epoch));

        var answer = Assert.Single(reduced.Effects.OfType<Respond>()).Response;
        AssertRefusal(answer, 502, "aws timed out for a/x — run dg job setup svc --refresh");
    }

    public static TheoryData<string> FailingEffects => ["resolve", "fetch"];

    [Theory]
    [MemberData(nameof(FailingEffects))]
    public void RefreshEffectFailed_AnswersTheBunStorageFailed500AndReleasesTheWindow(string which)
    {
        var job = JobEntries.Continuous(grant: "a");
        IDaemonEffect effect = which == "resolve"
            ? new Dg.Daemon.Jobs.ResolveRefreshSource(7, job, "a/x", "x")
            : new Dg.Daemon.Jobs.FetchRefreshSecret(7, "a/x", job, new Dg.Daemon.Jobs.SecretSource { SecretId = "id", Region = "us-east-1" });
        var start = TestStates.Start();
        var claimed = start with { Jobs = start.Jobs with { Limiter = start.Jobs.Limiter.Claim("a/x", 0).Limiter } };
        var failed = new Dg.Daemon.Runtime.EffectFailed(effect, "disk gone");

        var reduced = Dg.Daemon.State.RootReducer.Reduce(claimed, failed, new MessageFacts(TestStates.Epoch));

        var answer = Assert.Single(reduced.Effects.OfType<Respond>());
        Assert.Equal(7, answer.RequestId);
        AssertRefusal(answer.Response, 500, CredentialsReplies.StorageFailed);
        var logs = reduced.Effects.OfType<Dg.Daemon.Runtime.WriteLog>().Select(log => log.Text).ToList();
        Assert.Equal(["service API refresh failed: Error", "service API refresh: job=svc credential=a/x result=500"], logs);
        Assert.Equal(which == "fetch", !reduced.State.Jobs.Limiter.Windows["a/x"].Running);
    }

    [Fact]
    public void Refresh_Answer_NeverCarriesTheStoredValue()
    {
        var answer = Refresh(Body());

        Assert.DoesNotContain("fixture-value-a-x-31f9", SessionRig.Text(answer), StringComparison.Ordinal);
    }
}

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class ServiceApiRefreshReplayTests : IDisposable
{
    private readonly string _root = Directory.CreateTempSubdirectory("dg-refresh-replay-").FullName;

    public void Dispose()
    {
        SqliteConnection.ClearAllPools();
        Directory.Delete(_root, recursive: true);
    }

    public static TheoryData<string> Rows => JobFixtures.Names("refresh", "refresh");

    private string InstallAws(JsValue aws)
    {
        var bin = Path.Combine(_root, "bin");
        Directory.CreateDirectory(bin);
        if (aws.Has("absent"))
            return bin;
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fake aws is a POSIX script");
        File.WriteAllBytes(Path.Combine(_root, "out.bin"), aws.Bytes("stdoutBase64"));
        File.WriteAllBytes(Path.Combine(_root, "err.bin"), aws.Bytes("stderrBase64"));
        var script = Path.Combine(bin, "aws");
        File.WriteAllText(script, $"#!/bin/sh\n/bin/cat '{Path.Combine(_root, "out.bin")}'\n/bin/cat '{Path.Combine(_root, "err.bin")}' >&2\nexit {aws.Long("code")}\n");
        File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return bin;
    }

    [Theory]
    [MemberData(nameof(Rows))]
    public async Task Refresh_FixtureRow_GivesTheBunStatusAndText(string rowName)
    {
        var row = JobFixtures.Row("refresh", rowName);
        using var rig = new CredentialsCliRig(path: InstallAws(row.At("aws")));
        rig.Set("a/x", "fixture-value-a-x-31f9", new JsonObject());
        rig.Call("grant", new JsonObject { ["prefix"] = "a" });
        var token = File.ReadAllText(System.IO.Path.Combine(rig.GrantsDir, "a.token")).Trim();
        if (row.Has("sources"))
        {
            var sources = rig.Credentials.Home.Paths.JobSourcesPath;
            Directory.CreateDirectory(System.IO.Path.GetDirectoryName(sources)!);
            File.WriteAllText(sources, row.Text("sources"));
        }
        rig.Rig.JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes("{\"jobs\":{\"svc\":" + JobFixtures.Compact(row.At("entry")) + "}}"));
        var headers = new Dictionary<string, string>
        {
            ["Content-Type"] = "application/json",
            ["X-Dg-Grant-Prefix"] = "a",
            ["X-Dg-Grant-Token"] = token,
        };
        var expected = row.List("expect");

        for (var attempt = 0; attempt < row.Long("repeat"); attempt++)
        {
            var answer = await rig.RequestWhenReadyAsync("POST", "/service-api/v1/credentials", """{"operation":"refresh","name":"a/x","job":"svc"}""", headers, TimeSpan.FromSeconds(20));

            var body = SessionRig.Parse(answer);
            Assert.Equal(expected[attempt].Flag("ok"), body.GetProperty("ok").GetBoolean());
            if (expected[attempt].Flag("ok"))
                Assert.Equal(200, answer.Status);
            else
            {
                Assert.Equal(expected[attempt].Long("status"), answer.Status);
                Assert.Equal(expected[attempt].Text("error"), body.GetProperty("error").GetString());
            }
            Assert.DoesNotContain("s3cret", SessionRig.Text(answer), StringComparison.Ordinal);
        }
    }

    [Fact]
    public async Task Refresh_SourceRecordWhoseSetupDoneAnUpdateCleared_Answers409UntilJobSetupMarksTheJob()
    {
        var row = JobFixtures.Row("refresh", "fetches-the-value");
        using var rig = new CredentialsCliRig(path: InstallAws(row.At("aws")));
        rig.Set("a/x", "fixture-value-a-x-31f9", new JsonObject());
        rig.Call("grant", new JsonObject { ["prefix"] = "a" });
        var token = File.ReadAllText(System.IO.Path.Combine(rig.GrantsDir, "a.token")).Trim();
        var sources = rig.Credentials.Home.Paths.JobSourcesPath;
        Directory.CreateDirectory(System.IO.Path.GetDirectoryName(sources)!);
        var marked = JsonNode.Parse(row.Text("sources"))!.AsObject();
        var record = marked["a"]!.AsObject();
        var was = JobFixtures.Parse("""{"x":{"source":{"type":"aws-secretsmanager","secretId":"prod/old","region":"eu-west-1"}}}""");
        var now = JobFixtures.Parse(record["credentials"]!.ToJsonString());
        var reset = Dg.Daemon.Commands.Job.SourceUpdates.ResetSetupOnSourceChange(was, ["svc"], now, [new Dg.Daemon.Jobs.DeclaredJob("svc", JobFixtures.Parse("""{"credentials":["x"]}"""))]);
        var cleared = JsonNode.Parse(row.Text("sources"))!.AsObject();
        cleared["a"]!.AsObject()["setupDone"] = new JsonArray([.. reset.SetupDone!.Value.Select(name => (JsonNode)JsonValue.Create(name)!)]);
        rig.Rig.JobsConfig = JsJson.Parse(Encoding.UTF8.GetBytes("{\"jobs\":{\"svc\":" + JobFixtures.Compact(row.At("entry")) + "}}"));
        var headers = new Dictionary<string, string>
        {
            ["Content-Type"] = "application/json",
            ["X-Dg-Grant-Prefix"] = "a",
            ["X-Dg-Grant-Token"] = token,
        };
        const string body = """{"operation":"refresh","name":"a/x","job":"svc"}""";

        File.WriteAllText(sources, cleared.ToJsonString());
        var refused = await rig.RequestWhenReadyAsync("POST", "/service-api/v1/credentials", body, headers, TimeSpan.FromSeconds(20));
        File.WriteAllText(sources, marked.ToJsonString());
        var refreshed = await rig.RequestWhenReadyAsync("POST", "/service-api/v1/credentials", body, headers, TimeSpan.FromSeconds(20));

        Assert.Equal(["svc"], reset.Reset.ToArray());
        Assert.Equal(409, refused.Status);
        Assert.Equal("credential \"a/x\" has no source — run dg job setup svc", SessionRig.Parse(refused).GetProperty("error").GetString());
        Assert.Equal(200, refreshed.Status);
        Assert.True(SessionRig.Parse(refreshed).GetProperty("ok").GetBoolean());
    }
}
