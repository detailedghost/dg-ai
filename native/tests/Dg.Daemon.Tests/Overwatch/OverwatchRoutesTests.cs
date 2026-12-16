using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Json;
using Dg.Daemon.Wire;

namespace Dg.Daemon.Tests.Overwatch;

public sealed class OverwatchRoutesTests : IDisposable
{
    private const string Origin = SocketRig.ExtensionOrigin;
    private readonly CliRig _rig = new();
    private readonly long _cli;

    public OverwatchRoutesTests()
    {
        var session = _rig.Start("print-agent");
        _cli = _rig.Open(session);
        _rig.Send(_cli, "cli-overwatch-set", new JsonObject { ["chat"] = "print", ["task"] = "Prepare launch collateral", ["stage"] = "review", ["kind"] = "chat" });
    }

    public void Dispose() => _rig.Dispose();

    private static Dictionary<string, string> From(string? origin) => origin is null ? [] : new() { ["Origin"] = origin };

    private DaemonResponse Get(string path, string? origin = Origin, string? host = null, string method = "GET") =>
        _rig.Rig.Request(method, path, headers: From(origin), host: host);

    private DaemonResponse Post(string body, string? origin = Origin, string? host = null, string path = "/overwatch/action") =>
        _rig.Rig.Request("POST", path, body, SessionRig.Merge(SessionRig.JsonHeaders, From(origin)), host: host);

    private static bool NoStore(DaemonResponse response) =>
        response.Headers.Any(pair => string.Equals(pair.Key, "Cache-Control", StringComparison.OrdinalIgnoreCase) && pair.Value == "no-store");

    private static string Text(DaemonResponse response) => SessionRig.Text(response);

    private static string ValidatorTextOf(string body) => ChatFormat.ValidateOverwatchAction(JsJson.Parse(Encoding.UTF8.GetBytes(body))).Error!;

    [Fact]
    public void Get_WithThePinnedOrigin_AnswersTheBoardWithNoStore()
    {
        var answer = Get("/overwatch");

        Assert.Equal(200, answer.Status);
        Assert.True(NoStore(answer));
        var lane = SessionRig.Parse(answer).GetProperty("lanes")[0];
        Assert.Equal("print", lane.GetProperty("chat").GetString());
        Assert.Equal("print-agent", lane.GetProperty("publisher").GetString());
    }

    [Fact]
    public void Get_WithAForeignHost_IsRefusedByTheDaemonHostGuardBeforeTheRoute()
    {
        var answer = Get("/overwatch", host: "evil.example");

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: Host header is not the loopback authority", Text(answer));
        Assert.False(NoStore(answer));
    }

    [Theory]
    [InlineData("GET", "https://evil.example")]
    [InlineData("POST", "https://evil.example")]
    [InlineData("GET", "chrome-extension://bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb")]
    public void ForeignOrigin_Is400WithNoStore(string method, string origin)
    {
        var answer = method == "GET" ? Get("/overwatch", origin) : Post("""{"chat":"print","action":"approve"}""", origin);

        Assert.Equal(400, answer.Status);
        Assert.True(NoStore(answer));
        Assert.DoesNotContain("print-agent", Text(answer), StringComparison.Ordinal);
    }

    [Fact]
    public void Get_WithNoOriginAfterAPin_Is403WithNoStoreAndNoBoard()
    {
        var answer = Get("/overwatch", origin: null);

        Assert.Equal(403, answer.Status);
        Assert.True(NoStore(answer));
        Assert.DoesNotContain("print-agent", Text(answer), StringComparison.Ordinal);
    }

    [Fact]
    public void Post_BadBody_Is400WithTheValidatorTextAndNoStore()
    {
        const string body = """{"chat":"print","action":"explode"}""";

        var answer = Post(body);

        Assert.Equal(400, answer.Status);
        Assert.Equal(ValidatorTextOf(body), Text(answer));
        Assert.True(NoStore(answer));
        Assert.True(answer.NoSniff);
    }

    [Fact]
    public void Post_UnparseableBody_Is400WithNoStore()
    {
        var answer = Post("not json");

        Assert.Equal(400, answer.Status);
        Assert.True(NoStore(answer));
        Assert.Equal(0, _rig.Count("SELECT COUNT(*) FROM agent_messages WHERE recipient_identity = 'print-agent'"));
    }

    [Fact]
    public void Post_UnknownLane_Is404WithTheBunText()
    {
        var answer = Post("""{"chat":"missing","action":"approve"}""");

        Assert.Equal(404, answer.Status);
        Assert.Equal("no such overwatch lane", Text(answer));
        Assert.True(NoStore(answer));
        Assert.True(answer.NoSniff);
    }

    [Fact]
    public void Post_Success_QueuesOneAgentMessageFromTheBoardAndAnswersOk()
    {
        var answer = Post("""{"chat":"print","action":"reject","note":"Revise the launch copy\nthen request review"}""");

        Assert.Equal(200, answer.Status);
        Assert.True(NoStore(answer));
        Assert.Equal("""{"ok":true}""", Text(answer));
        var inserted = Assert.Single(_rig.Rig.Effects.OfType<Dg.Daemon.Store.InsertAgentMessage>(), effect => effect.RecipientIdentity == "print-agent");
        Assert.Equal("overwatch-board", inserted.SenderIdentity);
        Assert.Equal(ChatFormat.OverwatchSessionId, inserted.SenderSessionId);
        Assert.Equal("""{"overwatch":{"chat":"print","action":"reject","note":"Revise the launch copy\nthen request review"}}""", inserted.Body);
        Assert.Equal(1, _rig.Count("SELECT COUNT(*) FROM agent_messages WHERE recipient_identity = 'print-agent' AND sender_identity = 'overwatch-board'"));
    }

    [Theory]
    [InlineData("PUT", "/overwatch")]
    [InlineData("GET", "/overwatch/action")]
    [InlineData("DELETE", "/overwatch/action")]
    public void OtherMethodOrPath_Is404NotFoundWithNoStore(string method, string path)
    {
        var answer = Get(path, method: method);

        Assert.Equal(404, answer.Status);
        Assert.Equal("not found", Text(answer));
        Assert.True(NoStore(answer));
        Assert.True(answer.NoSniff);
    }
}
