using System.Text.Json;
using Dg.Core.Paths;
using Dg.Phone.Keys;
using Dg.Phone.Tests.Listener;

namespace Dg.Phone.Tests.Keys;

public sealed class SessionCredentialClientTests : IAsyncLifetime
{
    private const string SessionId = "session-1";
    private const string Token = "session-token-xyz";

    private static readonly GrantStoreOptions Fast = new(
        TimeSpan.FromMilliseconds(1500),
        // These tests assert the reply protocol. Give the loopback peer the normal request window.
        GrantStoreOptions.Default.Request,
        TimeSpan.FromMilliseconds(800)
    )
    {
        Lookup = TimeSpan.FromMilliseconds(300),
    };

    private readonly string _root = Directory.CreateTempSubdirectory("dg-phone-session-client-").FullName;
    private readonly FakeDaemon _daemon = new();
    private DgPaths _paths = null!;

    public ValueTask InitializeAsync()
    {
        _paths = PidTestPaths.In(_root);
        Directory.CreateDirectory(_paths.DaemonDir);
        Directory.CreateDirectory(_paths.SessionsDir);
        File.WriteAllText(
            _paths.PidPath,
            $$$"""{"pid":{{{Environment.ProcessId}}},"port":{{{_daemon.Port}}},"instanceId":"instance-1","versions":{"package":"9.7.0","protocol":1}}"""
        );
        File.WriteAllText(
            Path.Combine(_paths.SessionsDir, $"{SessionId}.json"),
            SessionFile(SessionId, Token)
        );
        return ValueTask.CompletedTask;
    }

    public async ValueTask DisposeAsync()
    {
        await _daemon.DisposeAsync();
        Directory.Delete(_root, recursive: true);
    }

    private SessionCredentialClient Client(string? session = SessionId) =>
        new(
            _paths,
            new Dictionary<string, string?> { ["DG_SESSION_ID"] = session },
            Fast
        );

    private string SessionFile(string id, string token) =>
        $$$"""{"sessionId":"{{{id}}}","token":"{{{token}}}","cwd":{{{Quote(_root)}}},"agentIdentity":"agent"}""";

    private static string Quote(string text) =>
        $"\"{text.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal)}\"";

    private static string Id(JsonElement frame) => frame.GetProperty("requestId").GetString()!;

    private static string Ok(JsonElement frame, string valueJson, string session = SessionId) =>
        $$$"""{"type":"cli-credentials-result","sessionId":"{{{session}}}","requestId":"{{{Id(frame)}}}","ok":true,"value":{{{valueJson}}}}""";

    private JsonDocument Sent() => JsonDocument.Parse(_daemon.Frame!);

    public static TheoryData<string> Operations =>
        PhoneFixtures.RowNames("vault/session.json", "rows", "label");

    [Theory]
    [MemberData(nameof(Operations))]
    public async Task Client_FixtureOperation_SendsTheHeadersAndFrameTheBunClientSends(string label)
    {
        var row = PhoneFixtures.Row("vault/session.json", "rows", label, "label");
        var operation = row.Text("operation");
        using var fixture = PhoneFixtures.Load("vault/session.json");
        var sessionId = fixture.RootElement.Text("sessionId");
        File.WriteAllText(
            Path.Combine(_paths.SessionsDir, $"{sessionId}.json"),
            SessionFile(sessionId, fixture.RootElement.Text("token"))
        );
        _daemon.Replies = frame =>
            [
                $$$"""{"type":"cli-credentials-result","sessionId":"{{{sessionId}}}","requestId":"{{{Id(frame)}}}","ok":true,"value":{{{(operation == "delete" ? "true" : "null")}}}}""",
            ];
        var client = Client(sessionId);
        var name = row.GetProperty("name").GetString();
        var cancel = TestContext.Current.CancellationToken;

        switch (operation)
        {
            case "get":
                await client.GetAsync(name!, cancel);
                break;
            case "set":
                await client.SetAsync(
                    name!,
                    row.Text("value"),
                    cancel,
                    row.TryGetProperty("createdBy", out var by) ? by.GetString()! : SessionCredentialClient.VaultCreator
                );
                break;
            case "grant":
                await client.GrantAsync(row.Text("prefix"), cancel);
                break;
            default:
                await client.DeleteAsync(name!, cancel);
                break;
        }

        using var sent = Sent();
        Assert.Equal(row.Text("frame"), _daemon.Frame!.Replace(Id(sent.RootElement), "@requestId@", StringComparison.Ordinal));
        foreach (var header in row.GetProperty("headers").EnumerateObject())
            Assert.Equal(header.Value.GetString(), _daemon.Headers[header.Name]);
        Assert.DoesNotContain("X-Dg-Grant-Token", _daemon.Headers.Keys);
    }

    [Fact]
    public async Task GetAsync_Session_SendsTheSessionHeadersAndAFrameWithoutAGrant()
    {
        _daemon.Replies = frame => [Ok(frame, """{"value":"abc","meta":{},"updatedAt":"now"}""")];

        var value = await Client().GetAsync("Phone-Vault/2027-W02", TestContext.Current.CancellationToken);

        Assert.Equal("abc", value);
        Assert.Equal(SessionId, _daemon.Headers["X-Dg-Session-Id"]);
        Assert.Equal(Token, _daemon.Headers["X-Dg-Session-Token"]);
        Assert.DoesNotContain("X-Dg-Grant-Token", _daemon.Headers.Keys);
        using var sent = Sent();
        Assert.Equal(
            ["type", "requestId", "operation", "name"],
            sent.RootElement.EnumerateObject().Select(static p => p.Name)
        );
        Assert.Equal("phone-vault/2027-w02", sent.RootElement.GetProperty("name").GetString());
    }

    [Fact]
    public async Task GetAsync_UnknownCredential_IsNull()
    {
        _daemon.Replies = frame => [Ok(frame, "null")];

        Assert.Null(await Client().GetAsync("phone-vault/none", TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task GetAsync_RepliesFromAnotherSession_AreIgnoredEvenForTheRightRequest()
    {
        _daemon.Replies = frame =>
            [
                Ok(frame, """{"value":"wrong"}""", session: "someone-else"),
                $$$"""{"type":"error","sessionId":"someone-else"}""",
                Ok(frame, """{"value":"right"}"""),
            ];

        Assert.Equal("right", await Client().GetAsync("phone-vault/x", TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task SetAsync_SendsTheValueWithTheVaultCreatorMeta()
    {
        _daemon.Replies = frame => [Ok(frame, "null")];

        await Client().SetAsync("phone-vault/2027-w02", new string('a', 64), TestContext.Current.CancellationToken);

        using var sent = Sent();
        Assert.Equal(
            ["type", "requestId", "operation", "name", "value", "meta"],
            sent.RootElement.EnumerateObject().Select(static p => p.Name)
        );
        Assert.Equal("set", sent.RootElement.GetProperty("operation").GetString());
        Assert.Equal(new string('a', 64), sent.RootElement.GetProperty("value").GetString());
        Assert.Equal("dg phone vault", sent.RootElement.GetProperty("meta").GetProperty("createdBy").GetString());
    }

    [Fact]
    public async Task GrantAsync_SendsThePrefix()
    {
        _daemon.Replies = frame => [Ok(frame, """{"prefix":"phone-vault","path":"/x"}""")];

        await Client().GrantAsync("phone-vault", TestContext.Current.CancellationToken);

        using var sent = Sent();
        Assert.Equal(
            ["type", "requestId", "operation", "prefix"],
            sent.RootElement.EnumerateObject().Select(static p => p.Name)
        );
        Assert.Equal("phone-vault", sent.RootElement.GetProperty("prefix").GetString());
    }

    [Theory]
    [InlineData("true", true)]
    [InlineData("false", false)]
    public async Task DeleteAsync_ReportsWhetherTheDaemonRemovedIt(string removed, bool expected)
    {
        _daemon.Replies = frame => [Ok(frame, removed)];

        Assert.Equal(expected, await Client().DeleteAsync("Phone-Vault/2027-W02", TestContext.Current.CancellationToken));
        using var sent = Sent();
        Assert.Equal("delete", sent.RootElement.GetProperty("operation").GetString());
        Assert.Equal("phone-vault/2027-w02", sent.RootElement.GetProperty("name").GetString());
    }

    [Fact]
    public async Task GetAsync_NoSessionResolves_ThrowsWithoutConnecting()
    {
        var failure = await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await Client("ghost").GetAsync("phone-vault/x", TestContext.Current.CancellationToken)
        );

        Assert.Contains("no dg session", failure.Message);
        Assert.Empty(_daemon.Headers);
    }

    [Fact]
    public async Task GetAsync_SessionRegisteredAfterAFailedCall_IsUsedByTheNextCall()
    {
        _daemon.Replies = frame => [Ok(frame, "null", session: "late")];
        var client = Client("late");
        await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await client.GetAsync("phone-vault/x", TestContext.Current.CancellationToken)
        );

        File.WriteAllText(Path.Combine(_paths.SessionsDir, "late.json"), SessionFile("late", "late-token"));
        await client.GetAsync("phone-vault/x", TestContext.Current.CancellationToken);

        Assert.Equal("late-token", _daemon.Headers["X-Dg-Session-Token"]);
    }

    [Fact]
    public async Task SetAsync_DaemonRefusesTheSocket_SaysTheDaemonIsNotRunning()
    {
        _daemon.RejectUpgrade = true;

        var failure = await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await Client().SetAsync("phone-vault/x", "v", TestContext.Current.CancellationToken)
        );

        Assert.Equal("dg daemon is not running; start it with dg agent start", failure.Message);
    }

    [Fact]
    public async Task SetAsync_DaemonSaysNotOk_ThrowsItsError()
    {
        _daemon.Replies = frame =>
            [$$$"""{"type":"cli-credentials-result","sessionId":"{{{SessionId}}}","requestId":"{{{Id(frame)}}}","ok":false,"error":"value too large"}"""];

        var failure = await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await Client().SetAsync("phone-vault/x", "v", TestContext.Current.CancellationToken)
        );

        Assert.Equal("value too large", failure.Message);
    }

    [Fact]
    public async Task GetAsync_ErrorFrameForTheSession_SaysTheDaemonCannotServeCredentials()
    {
        _daemon.Replies = _ => [$$$"""{"type":"error","sessionId":"{{{SessionId}}}"}"""];

        var failure = await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await Client().GetAsync("phone-vault/x", TestContext.Current.CancellationToken)
        );

        Assert.Contains("cannot serve credentials", failure.Message);
    }

    [Fact]
    public async Task GetAsync_InvalidName_IsRejectedBeforeAnyRequest()
    {
        var failure = await Assert.ThrowsAsync<GrantStoreException>(async () =>
            await Client().GetAsync("not valid!", TestContext.Current.CancellationToken)
        );

        Assert.StartsWith("credential name must be", failure.Message);
        Assert.Empty(_daemon.Headers);
    }
}
