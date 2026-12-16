using Dg.Core.Json;
using Dg.Daemon.Credentials;

namespace Dg.Daemon.Tests.Http;

public sealed class JobCredentialsRouteTests
{
    private const string Config = """{"jobs":{"svc":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false,"grant":"svc-grant"},"bare":{"continuous":true,"argv":["run"],"cwd":"/srv","enabled":false}}}""";

    private static SessionRig Rig() => new() { JobsConfig = JsJson.Parse(System.Text.Encoding.UTF8.GetBytes(Config)) };

    private static void AssertRefusal(DaemonResponse answer, int status, string error)
    {
        Assert.Equal(status, answer.Status);
        var body = SessionRig.Parse(answer);
        Assert.False(body.GetProperty("ok").GetBoolean());
        Assert.Equal(error, body.GetProperty("error").GetString());
    }

    [Fact]
    public void Post_WithAnUnreadableJobsTable_Answers500WithTheBunText()
    {
        var rig = Rig();
        rig.JobsConfigUnreadable = true;

        AssertRefusal(rig.Post("/jobs/svc/credentials", """{"operation":"status"}"""), 500, CredentialsReplies.JobsTableUnreadable);
    }

    [Fact]
    public void Post_WithAnUnreadableJobsTableButNoOwnerToken_StillAnswers401()
    {
        var rig = Rig();
        rig.JobsConfigUnreadable = true;

        AssertRefusal(rig.Post("/jobs/svc/credentials", """{"operation":"status"}""", owner: false), 401, "refused");
    }

    [Fact]
    public void Post_WithAnOriginHeader_IsRefusedBeforeTheOwnerCheck()
    {
        var answer = Rig().Post("/jobs/svc/credentials", """{"operation":"status"}""", owner: false, headers: new Dictionary<string, string> { ["Origin"] = "https://evil.example" });

        AssertRefusal(answer, 400, "refused: the job credential route rejects an Origin header");
    }

    [Fact]
    public void Post_WithoutTheOwnerToken_Answers401Refused()
    {
        AssertRefusal(Rig().Post("/jobs/svc/credentials", """{"operation":"status"}""", owner: false), 401, "refused");
    }

    [Fact]
    public void Get_WithTheOwnerToken_Answers404NotFoundInTheRefusalShape()
    {
        AssertRefusal(Rig().Request("GET", "/jobs/svc/credentials", owner: true), 404, "not found");
    }

    [Fact]
    public void Post_BadPercentEscapeInTheJobName_Answers400MalformedJobName()
    {
        AssertRefusal(Rig().Post("/jobs/%E0%A4%A/credentials", """{"operation":"status"}"""), 400, "malformed job name");
    }

    [Fact]
    public void Post_UnknownJob_Answers404WithTheBunText()
    {
        AssertRefusal(Rig().Post("/jobs/nope/credentials", """{"operation":"status"}"""), 404, "no job named \"nope\"");
    }

    [Fact]
    public void Post_JobWithoutAGrantPrefix_Answers409()
    {
        AssertRefusal(Rig().Post("/jobs/bare/credentials", """{"operation":"status"}"""), 409, "job \"bare\" has no credential prefix");
    }

    [Fact]
    public void Post_NotJsonContentType_Answers415()
    {
        var answer = Rig().Request("POST", "/jobs/svc/credentials", """{"operation":"status"}""", new Dictionary<string, string> { ["Content-Type"] = "text/plain" }, owner: true);

        AssertRefusal(answer, 415, "Content-Type must be application/json");
    }

    [Fact]
    public void Post_GetOperation_IsNeverAllowedOnThisRoute()
    {
        AssertRefusal(Rig().Post("/jobs/svc/credentials", """{"operation":"get","name":"svc-grant/x"}"""), 403, CredentialsReplies.NotAllowed);
    }

    [Fact]
    public void Post_UnknownOperation_ListsTheAllowedOnes()
    {
        AssertRefusal(
            Rig().Post("/jobs/svc/credentials", """{"operation":"nope"}"""),
            400,
            "\"operation\" must be one of status, set, delete, ensure-grant, rotate-grant"
        );
    }

    [Fact]
    public void Post_KeyTheOperationDoesNotTake_Answers400()
    {
        AssertRefusal(Rig().Post("/jobs/svc/credentials", """{"operation":"status","name":"x"}"""), 400, "request body has a key that this operation does not take");
    }

    [Fact]
    public void Post_NameOutsideTheGrantPrefix_Answers403()
    {
        AssertRefusal(Rig().Post("/jobs/svc/credentials", """{"operation":"delete","name":"other/key"}"""), 403, CredentialsReplies.NotAllowed);
    }

    [Fact]
    public void Post_NonStringName_Answers400()
    {
        AssertRefusal(Rig().Post("/jobs/svc/credentials", """{"operation":"delete","name":5}"""), 400, "\"name\" must be a string");
    }

    [Fact]
    public void Post_BodyNotAnObject_Answers400()
    {
        AssertRefusal(Rig().Post("/jobs/svc/credentials", "[1]"), 400, "request body must be a JSON object");
    }

    [Fact]
    public void Post_Refusals_NeverEchoASecretValueFromTheBody()
    {
        var answer = Rig().Post("/jobs/svc/credentials", """{"operation":"set","name":"other/key","value":"super-secret-value"}""");

        Assert.DoesNotContain("super-secret-value", SessionRig.Text(answer), StringComparison.Ordinal);
    }
}
