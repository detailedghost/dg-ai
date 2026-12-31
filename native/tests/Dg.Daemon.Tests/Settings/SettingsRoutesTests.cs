using System.Net.WebSockets;
using System.Text;
using System.Text.Json;
using Dg.Core.Config;
using Dg.Daemon.Http;
using Dg.Daemon.Settings;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Settings;

public sealed class SettingsRoutesTests
{
    private const string Phi = "https://chart.phi.test";
    private const long TokenTtlMs = 600_000;

    private static Dictionary<string, string> Page(SessionRig rig, string? token = null, string? origin = null)
    {
        var headers = new Dictionary<string, string> { ["Origin"] = origin ?? rig.LocalOrigin, ["Content-Type"] = "application/json" };
        if (token is not null)
            headers["Authorization"] = $"Bearer {token}";
        return headers;
    }

    private static string Code(SessionRig rig) => SessionRig.Parse(rig.Request("POST", "/settings/code", owner: true)).GetProperty("code").GetString()!;

    private static DaemonResponse Trade(SessionRig rig, string code, string? origin = null) =>
        rig.Request("POST", "/settings/session", $$"""{"code":"{{code}}"}""", Page(rig, origin: origin));

    private static string Token(SessionRig rig) => SessionRig.Parse(Trade(rig, Code(rig))).GetProperty("token").GetString()!;

    private static DaemonResponse Data(SessionRig rig, string? token, params (string Name, string Value)[] extra)
    {
        var headers = new Dictionary<string, string>();
        if (token is not null)
            headers["Authorization"] = $"Bearer {token}";
        foreach (var (name, value) in extra)
            headers[name] = value;
        var id = rig.BeginRequest("GET", "/settings/data", headers: headers);
        if (rig.EffectsOf<ListPhiSites>().Any(list => list.RequestId == id))
            rig.Send(new PhiSitesListed(id, rig.PwPhi!.Value));
        return rig.AnswerTo(id)!;
    }

    private static void AssertError(int status, string text, DaemonResponse answer)
    {
        Assert.Equal(status, answer.Status);
        Assert.Equal($$"""{"error":"{{text}}"}""", Heads.Text(answer));
        Assert.True(answer.NoSniff);
        Assert.Contains(answer.Headers, pair => pair is { Key: "Cache-Control", Value: "no-store" });
    }

    [Fact]
    public void Code_WithTheOwnerToken_GivesOnlyACodeAndNoStore()
    {
        var rig = new SessionRig();

        var answer = rig.Request("POST", "/settings/code", owner: true);

        Assert.Equal(200, answer.Status);
        Assert.Equal(["code"], SessionRig.Parse(answer).EnumerateObject().Select(field => field.Name));
        Assert.Contains(answer.Headers, pair => pair is { Key: "Cache-Control", Value: "no-store" });
    }

    [Fact]
    public void Code_WithNoOwnerTokenOrAWrongOne_Answers401()
    {
        var rig = new SessionRig();

        AssertError(401, "refused", rig.Request("POST", "/settings/code"));
        AssertError(401, "refused", rig.Request("POST", "/settings/code", headers: new Dictionary<string, string> { ["X-Dg-Owner-Token"] = "wrong" }));
    }

    [Fact]
    public void Code_WithAnOrigin_IsRefusedEvenWithTheOwnerToken()
    {
        var rig = new SessionRig();

        AssertError(400, "refused", rig.Request("POST", "/settings/code", headers: new Dictionary<string, string> { ["Origin"] = rig.LocalOrigin }, owner: true));
    }

    [Fact]
    public void Code_ThirtyOneInAMinute_LimitsTheLast()
    {
        var rig = new SessionRig();
        for (var i = 0; i < AttachLimiter.Limit; i++)
            Code(rig);

        AssertError(429, "too many requests", rig.Request("POST", "/settings/code", owner: true));
    }

    [Fact]
    public void Session_TradesACodeOnceForAToken()
    {
        var rig = new SessionRig();
        var code = Code(rig);

        var first = Trade(rig, code);

        Assert.Equal(200, first.Status);
        Assert.Equal(["token"], SessionRig.Parse(first).EnumerateObject().Select(field => field.Name));
        AssertError(404, "no such code", Trade(rig, code));
    }

    [Theory]
    [InlineData(PageCodes.DefaultTtlMs - 1, 200)]
    [InlineData(PageCodes.DefaultTtlMs, 404)]
    public void Session_CodeAge_EndsAtSixtySeconds(long age, int status)
    {
        var rig = new SessionRig();
        var code = Code(rig);
        rig.Now = rig.Now.AddMilliseconds(age);

        Assert.Equal(status, Trade(rig, code).Status);
    }

    [Theory]
    [InlineData("nope", "invalid JSON body")]
    [InlineData("null", "invalid JSON body")]
    [InlineData("{}", "body must carry a code")]
    [InlineData("""{"code":7}""", "body must carry a code")]
    public void Session_BadBody_Answers400(string body, string text)
    {
        var rig = new SessionRig();

        AssertError(400, text, rig.Request("POST", "/settings/session", body, Page(rig)));
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("http://127.0.0.1:9")]
    [InlineData(Origin.ChromeExtensionOrigin)]
    [InlineData("null")]
    public void EveryPageRoute_WithAForeignOrigin_IsRefusedAndTheCodeStaysGood(string origin)
    {
        var rig = new SessionRig();
        var token = Token(rig);
        var code = Code(rig);

        AssertError(400, "refused", Trade(rig, code, origin));
        AssertError(400, "refused", Data(rig, token, ("Origin", origin)));
        AssertError(400, "refused", rig.Request("POST", "/settings/sites", $$"""{"site":"{{Phi}}"}""", Page(rig, token, origin)));
        Assert.Empty(rig.EffectsOf<AddPhiSite>());
        Assert.Equal(200, Trade(rig, code).Status);
    }

    [Fact]
    public void PostRoutes_WithNoOrigin_AreRefused()
    {
        var rig = new SessionRig();
        var token = Token(rig);

        AssertError(400, "refused", rig.Request("POST", "/settings/session", $$"""{"code":"{{Code(rig)}}"}"""));
        AssertError(400, "refused", rig.Request("POST", "/settings/sites", $$"""{"site":"{{Phi}}"}""", new Dictionary<string, string> { ["Authorization"] = $"Bearer {token}" }));
    }

    [Fact]
    public void Data_WithTheToken_GivesTheSites()
    {
        var rig = new SessionRig { PwPhi = new PhiSitesRead([Phi], false) };

        var answer = Data(rig, Token(rig));

        Assert.Equal(200, answer.Status);
        Assert.Equal($$"""{"sites":["{{Phi}}"]}""", Heads.Text(answer));
    }

    [Fact]
    public void Data_FromAnotherSite_IsRefused()
    {
        var rig = new SessionRig();

        AssertError(400, "refused", Data(rig, Token(rig), ("Sec-Fetch-Site", "cross-site")));
    }

    [Fact]
    public void Data_WhenTheConfigCannotBeRead_IsAnErrorAndNotAnEmptyList()
    {
        var rig = new SessionRig { PwPhi = new PhiSitesRead([], true) };

        AssertError(500, "config.toml cannot be read. Next: run dg config doctor.", Data(rig, Token(rig)));
    }

    [Theory]
    [InlineData(TokenTtlMs - 1, 200)]
    [InlineData(TokenTtlMs, 401)]
    public void Token_Age_EndsAtTenMinutesAndUseDoesNotExtendIt(long age, int status)
    {
        var rig = new SessionRig();
        var token = Token(rig);
        rig.Now = rig.Now.AddMilliseconds(TokenTtlMs / 2);
        Assert.Equal(200, Data(rig, token).Status);
        rig.Now = rig.Now.AddMilliseconds(age - (TokenTtlMs / 2));

        Assert.Equal(status, Data(rig, token).Status);
        if (status == 401)
            AssertError(401, "refused", rig.Request("POST", "/settings/sites", $$"""{"site":"{{Phi}}"}""", Page(rig, token)));
    }

    [Fact]
    public void Sites_WhenTheTokenEndsWhileTheBodyArrives_WritesNothing()
    {
        var rig = new SessionRig();
        var headers = Page(rig, Token(rig));
        headers["Host"] = rig.Loopback;
        rig.Now = rig.Now.AddMilliseconds(TokenTtlMs - 1);
        rig.Send(new HttpRequestReceived(900, new DaemonRequest("POST", "/settings/sites", headers, ReadOnlyMemory<byte>.Empty)));
        rig.Now = rig.Now.AddMilliseconds(1);
        rig.Send(HttpBodyRead.Bytes(900, Encoding.UTF8.GetBytes($$"""{"site":"{{Phi}}"}""")));

        AssertError(401, "refused", rig.AnswerTo(900)!);
        Assert.Empty(rig.EffectsOf<AddPhiSite>());
    }

    [Fact]
    public void ChatAndSettingsCredentials_DoNotWorkForEachOther()
    {
        var rig = new SessionRig();
        var session = rig.StartSession();
        var chatCode = rig.Json("/chat/code", $$"""{"sessionId":"{{session.SessionId}}"}""").GetProperty("code").GetString()!;
        var settingsCode = Code(rig);

        AssertError(404, "no such code", Trade(rig, chatCode));
        Assert.Equal(404, rig.Request("POST", "/chat/exchange", $$"""{"code":"{{settingsCode}}"}""", Page(rig)).Status);
        AssertError(401, "refused", Data(rig, session.Token.Reveal()));
        AssertError(401, "refused", Data(rig, null));
        AssertError(401, "refused", Data(rig, SessionRig.OwnerValue));
        Assert.Empty(rig.EffectsOf<ListPhiSites>());
        Assert.Equal(403, rig.Request("POST", "/attach", """{"intent":"attach","sessionId":"x"}""", Page(rig, Token(rig))).Status);
    }

    [Theory]
    [InlineData("nope", "invalid JSON body")]
    [InlineData("{}", "body must carry a site")]
    [InlineData("""{"site":["https://a.test"]}""", "body must carry a site")]
    public void Sites_BadBody_Answers400AndWritesNothing(string body, string text)
    {
        var rig = new SessionRig();

        AssertError(400, text, rig.Request("POST", "/settings/sites", body, Page(rig, Token(rig))));
        Assert.Empty(rig.EffectsOf<AddPhiSite>());
    }

    [Fact]
    public void Sites_GoodBody_WaitsForTheWriteAndThenAnswersItsResult()
    {
        var rig = new SessionRig();
        var token = Token(rig);

        var saved = rig.BeginRequest("POST", "/settings/sites", $$"""{"site":"{{Phi}}"}""", Page(rig, token));
        Assert.Null(rig.AnswerTo(saved));
        rig.Send(new PhiSiteAdded(saved, null));
        var refused = rig.BeginRequest("POST", "/settings/sites", """{"site":"nope"}""", Page(rig, token));
        rig.Send(new PhiSiteAdded(refused, "the validator text"));

        Assert.Equal([Phi, "nope"], rig.EffectsOf<AddPhiSite>().Select(effect => effect.Site));
        Assert.Equal(204, rig.AnswerTo(saved)!.Status);
        AssertError(400, "the validator text", rig.AnswerTo(refused)!);
    }

    [Theory]
    [InlineData("GET", "/settings/code")]
    [InlineData("GET", "/settings/session")]
    [InlineData("GET", "/settings/sites")]
    [InlineData("POST", "/settings/data")]
    [InlineData("DELETE", "/settings/sites")]
    [InlineData("PUT", "/settings/sites")]
    [InlineData("POST", "/settings/removal")]
    public void OtherMethodsAndPaths_Answer404(string method, string path)
    {
        var rig = new SessionRig();

        Assert.Equal(404, rig.Request(method, path, "{}", Page(rig, Token(rig)), owner: true).Status);
    }

    private static async Task<ServeSessions.RawReply> SendAsync(ServeRun run, string method, string path, string? body = null, string? token = null, bool owner = false)
    {
        var bytes = Encoding.UTF8.GetBytes(body ?? "");
        var head = new StringBuilder($"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{run.Port}\r\nConnection: close");
        if (owner)
            head.Append($"\r\nX-Dg-Owner-Token: {ServeSessions.OwnerOf(run)}");
        else
            head.Append("\r\nSec-Fetch-Site: same-origin\r\nSec-Fetch-Mode: cors");
        if (method == "POST")
            head.Append($"\r\nContent-Type: application/json\r\nContent-Length: {bytes.Length}");
        if (method == "POST" && !owner)
            head.Append($"\r\nOrigin: http://127.0.0.1:{run.Port}");
        if (token is not null)
            head.Append($"\r\nAuthorization: Bearer {token}");
        return await ServeSessions.RawAsync(run, head.ToString(), bytes, TestContext.Current.CancellationToken);
    }

    private static JsonElement Json(ServeSessions.RawReply reply) => JsonDocument.Parse(reply.Body).RootElement;

    private static async Task<string> TokenAsync(ServeRun run)
    {
        await run.WaitForPidFileAsync();
        var code = Json(await SendAsync(run, "POST", "/settings/code", owner: true)).GetProperty("code").GetString();
        return Json(await SendAsync(run, "POST", "/settings/session", $$"""{"code":"{{code}}"}""")).GetProperty("token").GetString()!;
    }

    private static string WriteConfig(ServeRun run, string text)
    {
        var file = ServeSessions.PathsOf(run).ConfigTomlPath;
        Directory.CreateDirectory(Path.GetDirectoryName(file)!);
        File.WriteAllText(file, text);
        return file;
    }

    [Fact]
    public async Task Serve_WithNoExtension_AddsASiteThatTheFileAndThePageThenHold()
    {
        await using var run = ServeSessions.NewRun();
        var file = WriteConfig(run, $"[install]\ncli_only = true\n[pw]\nphi_sites = [\"{Phi}\"]\n");
        var token = await TokenAsync(run);

        var added = await SendAsync(run, "POST", "/settings/sites", """{"site":"https://records.phi.test"}""", token);
        var data = await SendAsync(run, "GET", "/settings/data", token: token);

        Assert.Equal(204, added.Status);
        Assert.Equal($$"""{"sites":["{{Phi}}","https://records.phi.test"]}""", data.Text);
        var toml = DgConfig.Parse(await File.ReadAllTextAsync(file, TestContext.Current.CancellationToken), file).Value!;
        Assert.Equal([Phi, "https://records.phi.test"], toml.PwPhiSites);
        Assert.True(toml.InstallCliOnly);
    }

    [Theory]
    [InlineData("https://chart.phi.test/path")]
    [InlineData("chart.phi.test")]
    [InlineData("")]
    public async Task Serve_ABadSite_AnswersTheValidatorTextAndLeavesTheFileUnchanged(string site)
    {
        await using var run = ServeSessions.NewRun();
        var text = $"# note\n[pw]\nphi_sites = [\"{Phi}\"]\n";
        var file = WriteConfig(run, text);
        var token = await TokenAsync(run);

        var refused = await SendAsync(run, "POST", "/settings/sites", $$"""{"site":"{{site}}"}""", token);

        Assert.Equal(400, refused.Status);
        Assert.Contains("a site key such as \"https://example.org\"", Json(refused).GetProperty("error").GetString(), StringComparison.Ordinal);
        Assert.Equal(text, await File.ReadAllTextAsync(file, TestContext.Current.CancellationToken));
    }

    private static async Task<JsonElement> NextPhiFrameAsync(ClientWebSocket socket)
    {
        using var message = new MemoryStream();
        var chunk = new byte[8192];
        while (true)
        {
            var read = await socket.ReceiveAsync(chunk, TestContext.Current.CancellationToken);
            Assert.NotEqual(WebSocketMessageType.Close, read.MessageType);
            message.Write(chunk, 0, read.Count);
            if (!read.EndOfMessage)
                continue;
            var frame = JsonDocument.Parse(message.ToArray()).RootElement;
            message.SetLength(0);
            if (frame.GetProperty("type").GetString() == "phi-sites")
                return frame;
        }
    }

    [Fact]
    public async Task Serve_AnAddedSite_ReachesTheExtensionAtItsNextKeepalive()
    {
        await using var run = ServeSessions.NewRun();
        WriteConfig(run, "");
        var session = await ServeSessions.StartAsync(run, run.Root, TestContext.Current.CancellationToken);
        var token = await TokenAsync(run);
        using var extension = new ClientWebSocket();
        extension.Options.SetRequestHeader("Origin", Origin.ChromeExtensionOrigin);
        await extension.ConnectAsync(new Uri($"ws://127.0.0.1:{run.Port}/ws"), TestContext.Current.CancellationToken);
        ValueTask SendFrame(string type) =>
            extension.SendAsync(
                Encoding.UTF8.GetBytes($$"""{"type":"{{type}}","protocolVersion":1,"sessionId":"{{session.GetProperty("sessionId").GetString()}}","token":"{{session.GetProperty("token").GetString()}}"}""").AsMemory(),
                WebSocketMessageType.Text,
                true,
                TestContext.Current.CancellationToken
            );
        await SendFrame("connect");
        Assert.Empty((await NextPhiFrameAsync(extension)).GetProperty("sites").EnumerateArray());

        Assert.Equal(204, (await SendAsync(run, "POST", "/settings/sites", $$"""{"site":"{{Phi}}"}""", token)).Status);
        await SendFrame("keepalive");

        Assert.Equal([Phi], (await NextPhiFrameAsync(extension)).GetProperty("sites").EnumerateArray().Select(site => site.GetString()));
    }
}
