using System.Net;
using System.Text.Json;

namespace Dg.Daemon.Tests.Host;

public sealed class HealthzTests(ServeHarness serve) : IClassFixture<ServeHarness>
{
    private const string RefusedBody = "refused: Host header is not the loopback authority";

    [Fact]
    public async Task Healthz_LoopbackHostNoOrigin_Returns200WithIdentityKeys()
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/healthz", serve.LoopbackAuthority), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
        using var json = JsonDocument.Parse(await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
        var root = json.RootElement;
        Assert.Equal("dg-daemon", root.GetProperty("daemon").GetString());
        Assert.Equal(JsonValueKind.Number, root.GetProperty("protocolVersion").ValueKind);
        Assert.False(string.IsNullOrEmpty(root.GetProperty("instanceId").GetString()));
        Assert.False(string.IsNullOrEmpty(root.GetProperty("daemonId").GetString()));
    }

    [Fact]
    public async Task Healthz_EvilHost_Returns204WithEmptyBody()
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/healthz", "evil.example"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal("", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task Healthz_ForeignOrigin_Returns204WithEmptyBody()
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(
            serve.Get("/healthz", serve.LoopbackAuthority, origin: "https://example.com"),
            TestContext.Current.CancellationToken
        );

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
        Assert.Equal("", await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task OtherPath_EvilHost_Returns400WithRefusedBody()
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/other", "evil.example"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.BadRequest, response.StatusCode);
        Assert.Equal(RefusedBody, await response.Content.ReadAsStringAsync(TestContext.Current.CancellationToken));
    }

    [Theory]
    [InlineData("localhost")]
    [InlineData("LOCALHOST")]
    [InlineData("[::1]")]
    public async Task Healthz_LoopbackAliasHost_Returns200(string name)
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/healthz", $"{name}:{serve.Port}"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Healthz_LoopbackNameOnWrongPort_Returns204()
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/healthz", $"127.0.0.1:{serve.Port + 1}"), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    [Theory]
    [InlineData("http://127.0.0.1:3000")]
    [InlineData("https://example.com")]
    public async Task Healthz_BrowserOrigin_Returns204(string origin)
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/healthz", serve.LoopbackAuthority, origin), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NoContent, response.StatusCode);
    }

    [Theory]
    [InlineData("chrome-extension://abcdef")]
    [InlineData("not a url")]
    public async Task Healthz_NonBrowserOrigin_Returns200(string origin)
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/healthz", serve.LoopbackAuthority, origin), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.OK, response.StatusCode);
    }

    [Fact]
    public async Task Healthz_MissingHostHeader_Returns204()
    {
        var reply = await serve.RawExchangeAsync("GET /healthz HTTP/1.0\r\n\r\n", TestContext.Current.CancellationToken);

        Assert.StartsWith("HTTP/1.1 204", reply);
    }

    [Fact]
    public async Task LoopbackPathUnknown_Returns404()
    {
        using var client = serve.NewClient();

        using var response = await client.SendAsync(serve.Get("/nope", serve.LoopbackAuthority), TestContext.Current.CancellationToken);

        Assert.Equal(HttpStatusCode.NotFound, response.StatusCode);
    }
}
