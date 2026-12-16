using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed class ServiceApiTests : IDisposable
{
    private const string Path = "/service-api/v1/credentials";
    private const string PrefixHeader = "X-Dg-Grant-Prefix";
    private const string TokenHeader = "X-Dg-Grant-Token";
    private const string SessionHeader = "X-Dg-Session-Id";
    private const string BrowserText = "refused: the service API rejects a browser Origin";
    private const string NameRule =
        "credential name must be 1 to 128 letters, digits, dots, underscores, slashes or hyphens, starting with a letter or digit";

    private static readonly Dictionary<string, string> Seeded = new(StringComparer.Ordinal)
    {
        ["a/x"] = "fixture-value-a-x-31f9",
        ["a/y"] = "fixture-value-a-y-77c2",
        ["ab/x"] = "fixture-value-ab-x-90d1",
        ["b/z"] = "fixture-value-b-z-5e6a",
    };

    private readonly CredentialsCliRig _rig = new();
    private readonly Dictionary<string, string> _tokens = new(StringComparer.Ordinal);

    public ServiceApiTests()
    {
        foreach (var (name, value) in Seeded)
            _rig.Set(name, value, new JsonObject { ["tag"] = name });
        foreach (var prefix in new[] { "a", "b", "empty" })
            Grant(prefix);
    }

    public void Dispose()
    {
        _rig.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private string Grant(string prefix)
    {
        _rig.Call("grant", new JsonObject { ["prefix"] = prefix });
        return _tokens[prefix] = File.ReadAllText(System.IO.Path.Combine(_rig.GrantsDir, $"{prefix}.token")).Trim();
    }

    private DaemonResponse Post(
        string? body = null,
        string? raw = null,
        string prefix = "a",
        IReadOnlyDictionary<string, string?>? headers = null,
        string method = "POST",
        string path = Path,
        string? host = null
    )
    {
        var sent = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase)
        {
            ["Content-Type"] = "application/json",
            [PrefixHeader] = prefix,
            [TokenHeader] = _tokens[prefix],
        };
        foreach (var (name, value) in headers ?? new Dictionary<string, string?>())
        {
            if (value is null)
                sent.Remove(name);
            else
                sent[name] = value;
        }
        return _rig.Rig.Request(method, path, raw ?? body ?? J(("operation", "list")), sent, host: host);
    }

    private static string J(params (string Key, object? Value)[] pairs)
    {
        var node = new JsonObject();
        foreach (var (key, value) in pairs)
            node[key] = value switch
            {
                null => null,
                JsonNode json => json,
                string text => JsonValue.Create(text),
                _ => throw new ArgumentException($"unsupported member {key}"),
            };
        return node.ToJsonString();
    }

    private static Dictionary<string, string?> With(string name, string? value) => new() { [name] = value };

    private static string Text(DaemonResponse response) => Encoding.UTF8.GetString(response.Body.Span);

    private static JsonElement Json(DaemonResponse response) => JsonDocument.Parse(response.Body).RootElement.Clone();

    private static void AssertHardened(DaemonResponse response)
    {
        Assert.True(response.NoSniff);
        Assert.Contains(new KeyValuePair<string, string>("Cache-Control", "no-store"), response.Headers);
    }

    private static void AssertJson(DaemonResponse response, int status)
    {
        Assert.Equal(status, response.Status);
        Assert.Equal("application/json", response.ContentType.Split(';')[0].Trim());
        AssertHardened(response);
    }

    private static void AssertNotAllowed(DaemonResponse response, int status)
    {
        AssertJson(response, status);
        Assert.Equal("""{"ok":false,"error":"Credential request not allowed for this caller."}""", Text(response));
    }

    [Fact]
    public void List_BelowThePrefix_ReturnsNamesMetaAndUpdatedAtWithNoValue()
    {
        var response = Post();

        AssertJson(response, 200);
        var body = Json(response);
        Assert.True(body.GetProperty("ok").GetBoolean());
        var entries = body.GetProperty("value").EnumerateArray().ToList();
        Assert.Equal(["a/x", "a/y"], entries.Select(entry => entry.GetProperty("name").GetString()));
        Assert.All(entries, entry => Assert.Equal(["meta", "name", "updatedAt"], entry.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal)));
        Assert.DoesNotContain("fixture-value", Text(response), StringComparison.Ordinal);
    }

    [Fact]
    public void List_PrefixWithNoCredential_ReturnsAnEmptyArray()
    {
        var response = Post(prefix: "empty");

        AssertJson(response, 200);
        Assert.Equal("""{"ok":true,"value":[]}""", Text(response));
    }

    [Fact]
    public void List_ContentTypeWithACharsetParameter_IsAccepted() =>
        Assert.Equal(200, Post(headers: With("Content-Type", "application/json; charset=utf-8")).Status);

    [Fact]
    public void List_WithAValidGrant_MarksTheGrantUsed()
    {
        Post();

        var grants = _rig.Call("grant-list").GetProperty("value").EnumerateArray();

        Assert.NotEqual(JsonValueKind.Null, grants.First(grant => grant.GetProperty("prefix").GetString() == "a").GetProperty("lastUsedAt").ValueKind);
    }

    [Fact]
    public void Get_NameBelowThePrefix_ReturnsTheSameValueAsTheSocketPath()
    {
        var response = Post(J(("operation", "get"), ("name", "a/x")));

        AssertJson(response, 200);
        var http = Json(response).GetProperty("value");
        var socket = _rig.Get("a/x").GetProperty("value");
        Assert.Equal(Seeded["a/x"], http.GetProperty("value").GetString());
        Assert.Equal(socket.GetRawText(), http.GetRawText());
    }

    [Fact]
    public void Get_AbsentNameBelowThePrefix_ReturnsNull()
    {
        var response = Post(J(("operation", "get"), ("name", "a/missing")));

        AssertJson(response, 200);
        Assert.Equal("""{"ok":true,"value":null}""", Text(response));
    }

    public static TheoryData<string, string?, string?> Unauthorized => new()
    {
        { "an absent grant prefix header", "X-Dg-Grant-Prefix", null },
        { "an absent grant token header", "X-Dg-Grant-Token", null },
        { "an unknown prefix", "X-Dg-Grant-Prefix", "nobody" },
        { "an incorrect token", "X-Dg-Grant-Token", "wrong-token" },
        { "the token of another prefix", "X-Dg-Grant-Prefix", "b" },
        { "a session id header beside a valid grant", "X-Dg-Session-Id", "any-session" },
        { "a malformed prefix header", "X-Dg-Grant-Prefix", "A/../b" },
    };

    [Theory]
    [MemberData(nameof(Unauthorized))]
    public void Post_WithoutAValidGrant_Answers401WithTheNotAllowedBody(string label, string? header, string? value)
    {
        var response = Post(headers: With(header!, value));

        AssertNotAllowed(response, 401);
        Assert.NotNull(label);
    }

    [Fact]
    public void Post_WrongToken_Answers401BeforeItChecksTheContentType()
    {
        var headers = new Dictionary<string, string?> { [TokenHeader] = "wrong", ["Content-Type"] = "text/plain" };

        Assert.Equal(401, Post(headers: headers).Status);
    }

    [Fact]
    public void Get_WithTheTokenOfPrefixB_NeverReadsPrefixA()
    {
        var response = Post(J(("operation", "get"), ("name", "a/x")), prefix: "b");

        AssertNotAllowed(response, 403);
        Assert.DoesNotContain(Seeded["a/x"], Text(response), StringComparison.Ordinal);
    }

    [Fact]
    public void Post_NameOutsideThePrefixAndOperationsThatAreNotGetListOrRefresh_Answer403AndChangeNothing()
    {
        var before = _rig.Call("list").GetProperty("value").GetRawText();
        var bodies = new[]
        {
            J(("operation", "get"), ("name", "b/z")),
            J(("operation", "get"), ("name", "ab/x")),
            J(("operation", "get"), ("name", "a")),
            J(("operation", "set"), ("name", "a/new"), ("value", "v"), ("meta", new JsonObject())),
            J(("operation", "delete"), ("name", "a/x")),
            J(("operation", "grant"), ("prefix", "a")),
            J(("operation", "revoke"), ("prefix", "a")),
            J(("operation", "grant-list")),
            J(("operation", "unknown-operation")),
            J(("operation", "refresh"), ("name", "a/x"), ("job", "no-such-job")),
        };

        foreach (var body in bodies)
            AssertNotAllowed(Post(body), 403);

        Assert.Equal(before, _rig.Call("list").GetProperty("value").GetRawText());
        Assert.Equal(Seeded["a/x"], _rig.Get("a/x").GetProperty("value").GetProperty("value").GetString());
        Assert.Equal(3, _rig.Call("grant-list").GetProperty("value").GetArrayLength());
    }

    [Fact]
    public void Post_OperationIsCheckedBeforeTheExtraBodyKeys() =>
        Assert.Equal(403, Post(J(("operation", "set"), ("name", "a/x"), ("value", "v"), ("prefix", "b"))).Status);

    [Fact]
    public void Post_NamePrefixIsCheckedBeforeTheNameSyntax() =>
        Assert.Equal(403, Post(J(("operation", "get"), ("name", "b/UPPER CASE"))).Status);

    private string Reason(DaemonResponse response)
    {
        AssertJson(response, 400);
        var body = Json(response);
        Assert.False(body.GetProperty("ok").GetBoolean());
        return body.GetProperty("error").GetString()!;
    }

    [Theory]
    [InlineData("[]")]
    [InlineData("null")]
    [InlineData("\"text\"")]
    [InlineData("7")]
    [InlineData("{not json")]
    public void Post_BodyThatIsNotAJsonObject_Answers400(string raw) =>
        Assert.Equal("request body must be a JSON object", Reason(Post(raw: raw)));

    [Theory]
    [InlineData("{}")]
    [InlineData("""{"operation":1}""")]
    [InlineData("""{"operation":null}""")]
    [InlineData("""{"operation":["list"]}""")]
    public void Post_OperationThatIsNotAString_Answers400(string raw) =>
        Assert.Equal("\"operation\" must be a string", Reason(Post(raw: raw)));

    [Theory]
    [InlineData("""{"operation":"get"}""")]
    [InlineData("""{"operation":"get","name":5}""")]
    [InlineData("""{"operation":"get","name":null}""")]
    public void Get_NameThatIsNotAString_Answers400(string raw) =>
        Assert.Equal("\"name\" must be a string", Reason(Post(raw: raw)));

    [Fact]
    public void Get_NameBelowThePrefixThatBreaksTheNameRules_AnswersTheValidatorText() =>
        Assert.Equal(NameRule, Reason(Post(J(("operation", "get"), ("name", "a/Not Valid")))));

    [Theory]
    [InlineData("""{"operation":"list","prefix":"b"}""", "prefix")]
    [InlineData("""{"operation":"list","grant":{"prefix":"b","token":"t"}}""", "grant")]
    [InlineData("""{"operation":"list","name":"a/x"}""", "name")]
    [InlineData("""{"operation":"get","name":"a/x","prefix":"b"}""", "prefix")]
    [InlineData("""{"operation":"get","name":"a/x","grant":{}}""", "grant")]
    [InlineData("""{"operation":"get","name":"a/x","value":"v"}""", "value")]
    [InlineData("""{"operation":"get","name":"a/x","zzz":"v"}""", "other")]
    public void Post_KeyThatTheOperationDoesNotSupport_Answers400NamingTheKeyOrOther(string raw, string key) =>
        Assert.Equal($"request body key \"{key}\" is not supported", Reason(Post(raw: raw)));

    [Fact]
    public void Post_Marker_IsNeverEchoedInAResponseOrALogLine()
    {
        const string marker = "echo-marker-5b0c93e1";
        var responses = new[]
        {
            Post(J(("operation", marker))),
            Post(raw: $$"""{"operation":"list","{{marker}}":"{{marker}}"}"""),
            Post(J(("operation", "get"), ("name", $"a/{marker.ToUpperInvariant()}"))),
            Post(raw: $$"""{"operation":"get","name":5,"extra":"{{marker}}"}""", headers: With("X-Marker", marker)),
        };

        Assert.All(responses, response => Assert.DoesNotContain(marker, Text(response), StringComparison.OrdinalIgnoreCase));
        Assert.All(_rig.Rig.LogLines.Concat(_rig.Rig.Log), line => Assert.DoesNotContain(marker, line, StringComparison.OrdinalIgnoreCase));
    }

    [Theory]
    [InlineData("text/plain")]
    [InlineData("application/x-www-form-urlencoded")]
    public void Post_OtherContentType_Answers415WithThePlainText(string contentType)
    {
        var response = Post(headers: With("Content-Type", contentType));

        Assert.Equal(415, response.Status);
        Assert.StartsWith("text/plain", response.ContentType, StringComparison.Ordinal);
        AssertHardened(response);
        Assert.Equal("Content-Type must be application/json", Text(response));
    }

    [Fact]
    public void Post_NoContentType_Answers415() => Assert.Equal(415, Post(headers: With("Content-Type", null)).Status);

    [Fact]
    public void Post_BodyAboveTheCap_Answers413()
    {
        var response = Post(J(("operation", "list"), ("pad", new string('x', 70 * 1024))));

        AssertJson(response, 413);
        Assert.Equal("request body is too large", Json(response).GetProperty("error").GetString());
    }

    [Fact]
    public void Post_BrowserOrigin_Answers400WithThePlainTextEvenWithAValidGrant()
    {
        var response = Post(headers: With("Origin", "https://evil.example"));

        Assert.Equal(400, response.Status);
        Assert.StartsWith("text/plain", response.ContentType, StringComparison.Ordinal);
        AssertHardened(response);
        Assert.Equal(BrowserText, Text(response));
    }

    [Fact]
    public void Post_BrowserOrigin_IsCheckedBeforeTheGrant()
    {
        var headers = new Dictionary<string, string?> { ["Origin"] = "https://evil.example", [TokenHeader] = null };

        var response = Post(headers: headers);

        Assert.Equal(400, response.Status);
        Assert.Equal(BrowserText, Text(response));
    }

    [Fact]
    public void Post_HostThatIsNotTheLoopbackAuthority_Answers400() => Assert.Equal(400, Post(host: "evil.example").Status);

    [Theory]
    [InlineData("GET")]
    [InlineData("PUT")]
    [InlineData("DELETE")]
    [InlineData("HEAD")]
    [InlineData("OPTIONS")]
    public void Request_MethodOtherThanPost_Answers404WithTheHardenedHeaders(string method)
    {
        var response = Post(method: method);

        Assert.Equal(404, response.Status);
        AssertHardened(response);
    }

    [Theory]
    [InlineData("/service-api/v1/credentials/")]
    [InlineData("/service-api/v1/other")]
    public void Post_TrailingSlashOrSiblingPath_Answers404(string path) => Assert.Equal(404, Post(path: path).Status);

    [Fact]
    public void Post_AfterRevoke_Answers401WithTheNotAllowedBody()
    {
        Grant("gone");
        _rig.Set("gone/v", "gone-fixture-1a2b");
        Assert.Equal(200, Post(prefix: "gone").Status);
        _rig.Call("revoke", new JsonObject { ["prefix"] = "gone" });

        AssertNotAllowed(Post(prefix: "gone"), 401);
    }

    [Fact]
    public void Post_OldTokenAfterANewGrant_Answers401AndTheNewTokenWorks()
    {
        var old = Grant("rot");
        Grant("rot");

        var stale = Post(prefix: "rot", headers: With(TokenHeader, old));

        Assert.Equal(401, stale.Status);
        Assert.Equal(200, Post(prefix: "rot").Status);
    }

    [Fact]
    public void Post_Logs_HoldNoTokenAndNoCredentialValue()
    {
        Post(J(("operation", "get"), ("name", "a/x")));

        var lines = _rig.Rig.LogLines.Concat(_rig.Rig.Log).ToList();

        foreach (var secret in _tokens.Values.Concat(Seeded.Values))
            Assert.All(lines, line => Assert.DoesNotContain(secret, line, StringComparison.Ordinal));
    }

    [Fact]
    public void Post_StoreThatThrows_Answers500WithTheStorageTextAndLogsNoRequestOrExceptionText()
    {
        _rig.Rig.Fail = effect => effect is ICredentialsEffect;

        var response = Post();

        AssertJson(response, 500);
        Assert.Equal(
            """{"ok":false,"error":"Credential storage failed; check daemon health and encryption key access."}""",
            Text(response)
        );
        var lines = _rig.Rig.LogLines.Concat(_rig.Rig.Log).ToList();
        Assert.All(lines, line => Assert.DoesNotContain("effect failed", line, StringComparison.Ordinal));
        Assert.All(lines, line => Assert.DoesNotContain(TokenHeader, line, StringComparison.Ordinal));
    }

    [Fact]
    public void Post_CasedSessionHeaderName_StillCountsAsASessionIdHeader() =>
        Assert.Equal(401, Post(headers: With(SessionHeader.ToLowerInvariant(), "any-session")).Status);
}
