using Dg.Daemon.Pages;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Pages;

public sealed class LocalPagesTests
{
    private const int Port = 4100;

    private static readonly string[] Html = ["chat", "board", "secret", "settings"];
    private static readonly string[] Scripts = ["chat.js", "board.js", "secret.js", "settings.js"];

    private static string DistFile(string name) => RepoPaths.Combine("pkg", "pages", "dist", name);

    private static string? Header(DaemonResponse response, string name) =>
        response.Headers.Where(pair => string.Equals(pair.Key, name, StringComparison.OrdinalIgnoreCase)).Select(pair => pair.Value).FirstOrDefault()
        ?? (string.Equals(name, "X-Content-Type-Options", StringComparison.OrdinalIgnoreCase) && response.NoSniff ? "nosniff" : null);

    private static string Csp(int port) =>
        $"default-src 'none'; script-src 'self'; connect-src 'self' ws://127.0.0.1:{port}; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:";

    [Theory]
    [InlineData("chat")]
    [InlineData("board")]
    [InlineData("secret")]
    [InlineData("settings")]
    public void Answer_HtmlPage_CarriesTheFiveHardeningHeadersAndTheDistBytes(string page)
    {
        var response = LocalPages.Answer($"/{page}", Port)!;

        Assert.Equal(200, response.Status);
        Assert.Equal("text/html; charset=utf-8", response.ContentType);
        Assert.Equal("nosniff", Header(response, "X-Content-Type-Options"));
        Assert.Equal("DENY", Header(response, "X-Frame-Options"));
        Assert.Equal("no-store", Header(response, "Cache-Control"));
        Assert.Equal(Csp(Port), Header(response, "Content-Security-Policy"));
        Assert.Equal(File.ReadAllBytes(DistFile($"{page}.html")), response.Body.ToArray());
    }

    [Theory]
    [InlineData("chat.js")]
    [InlineData("board.js")]
    [InlineData("secret.js")]
    [InlineData("settings.js")]
    public void Answer_ScriptPage_IsJavaScriptWithTheHardeningHeadersAndNoPolicy(string script)
    {
        var response = LocalPages.Answer($"/{script}", Port)!;

        Assert.Equal(200, response.Status);
        Assert.Equal("text/javascript; charset=utf-8", response.ContentType);
        Assert.Equal("nosniff", Header(response, "X-Content-Type-Options"));
        Assert.Equal("DENY", Header(response, "X-Frame-Options"));
        Assert.Equal("no-store", Header(response, "Cache-Control"));
        Assert.Null(Header(response, "Content-Security-Policy"));
        Assert.Equal(File.ReadAllBytes(DistFile(script)), response.Body.ToArray());
    }

    [Fact]
    public void Answer_ConnectSource_FollowsTheBoundPort()
    {
        Assert.Equal(Csp(9), Header(LocalPages.Answer("/chat", 9)!, "Content-Security-Policy"));
        Assert.Contains("ws://127.0.0.1:65535;", Header(LocalPages.Answer("/chat", 65535)!, "Content-Security-Policy"), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("/")]
    [InlineData("/chat/")]
    [InlineData("/Chat")]
    [InlineData("/chat.html")]
    [InlineData("/constructor")]
    [InlineData("/__proto__")]
    [InlineData("/toString")]
    public void Answer_NotAPagePath_IsNull(string path)
    {
        Assert.Null(LocalPages.Answer(path, Port));
    }

    [Fact]
    public void Embedded_EightPageFiles_AreTheDistFilesByLogicalName()
    {
        var names = typeof(LocalPages).Assembly.GetManifestResourceNames().Where(name => name.StartsWith("pages/", StringComparison.Ordinal)).Order(StringComparer.Ordinal).ToList();
        var expected = Html.Select(page => $"pages/{page}.html").Concat(Scripts.Select(script => $"pages/{script}")).Order(StringComparer.Ordinal).ToList();

        Assert.Equal(expected, names);
        foreach (var name in names)
        {
            using var stream = typeof(LocalPages).Assembly.GetManifestResourceStream(name)!;
            using var copy = new MemoryStream();
            stream.CopyTo(copy);
            Assert.Equal(File.ReadAllBytes(DistFile(name["pages/".Length..])), copy.ToArray());
        }
    }

    [Fact]
    public void Route_GetOfAPagePath_AnswersThroughTheTableWithTheSameBytes()
    {
        var rig = new SessionRig();

        var answer = rig.Request("GET", "/chat.js");

        Assert.Equal(200, answer.Status);
        Assert.Equal(File.ReadAllBytes(DistFile("chat.js")), answer.Body.ToArray());
        Assert.Equal("no-store", Header(answer, "Cache-Control"));
    }

    [Theory]
    [InlineData("POST")]
    [InlineData("PUT")]
    [InlineData("DELETE")]
    public void Route_NonGetOfAPagePath_Answers404NotFound(string method)
    {
        var rig = new SessionRig();

        var answer = rig.Request(method, "/chat");

        Assert.Equal(404, answer.Status);
        Assert.Equal("not found", Heads.Text(answer));
    }

    [Fact]
    public void Route_PageWithAForeignHost_IsRefusedByTheHostGuardFirst()
    {
        var rig = new SessionRig();

        var answer = rig.Request("GET", "/chat", host: "evil.example:4100");

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: Host header is not the loopback authority", Heads.Text(answer));
    }

    [Theory]
    [InlineData("/chat", "text/html; charset=utf-8", true)]
    [InlineData("/board", "text/html; charset=utf-8", true)]
    [InlineData("/secret", "text/html; charset=utf-8", true)]
    [InlineData("/settings", "text/html; charset=utf-8", true)]
    [InlineData("/chat.js", "text/javascript; charset=utf-8", false)]
    [InlineData("/board.js", "text/javascript; charset=utf-8", false)]
    [InlineData("/secret.js", "text/javascript; charset=utf-8", false)]
    [InlineData("/settings.js", "text/javascript; charset=utf-8", false)]
    public async Task Serve_PageOnTheRealSocket_WritesTheHardeningHeadersAndTheDistBytes(string path, string contentType, bool policy)
    {
        await using var run = ServeSessions.NewRun();

        var reply = await ServeSessions.RawAsync(run, $"GET {path} HTTP/1.1\r\nHost: 127.0.0.1:{run.Port}\r\nConnection: close", default, TestContext.Current.CancellationToken);

        Assert.Equal(200, reply.Status);
        Assert.Equal(contentType, reply.Headers["Content-Type"]);
        Assert.Equal("nosniff", reply.Headers["X-Content-Type-Options"]);
        Assert.Equal("DENY", reply.Headers["X-Frame-Options"]);
        Assert.Equal("no-store", reply.Headers["Cache-Control"]);
        if (policy)
            Assert.Equal(Csp(run.Port), reply.Headers["Content-Security-Policy"]);
        else
            Assert.DoesNotContain("Content-Security-Policy", reply.Headers.Keys, StringComparer.OrdinalIgnoreCase);
        Assert.Equal(File.ReadAllBytes(DistFile(path.TrimStart('/').Contains('.', StringComparison.Ordinal) ? path.TrimStart('/') : $"{path.TrimStart('/')}.html")), reply.Body);
    }

    [Theory]
    [InlineData("GET", "/nope")]
    [InlineData("POST", "/chat")]
    [InlineData("GET", "/pair")]
    public async Task Serve_NotFoundOnTheRealSocket_CarriesNoHardeningHeaderAndTheBareText(string method, string path)
    {
        await using var run = ServeSessions.NewRun();
        var head = $"{method} {path} HTTP/1.1\r\nHost: 127.0.0.1:{run.Port}\r\nContent-Length: 0\r\nConnection: close";

        var reply = await ServeSessions.RawAsync(run, head, default, TestContext.Current.CancellationToken);

        Assert.Equal(404, reply.Status);
        Assert.Equal("not found", reply.Text);
        Assert.StartsWith("text/plain", reply.Headers["Content-Type"], StringComparison.Ordinal);
        foreach (var name in new[] { "X-Content-Type-Options", "X-Frame-Options", "Cache-Control", "Content-Security-Policy" })
            Assert.DoesNotContain(name, reply.Headers.Keys, StringComparer.OrdinalIgnoreCase);
    }
}
