using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Redact;
using Dg.Daemon.Store;
using Dg.Daemon.Tests.Rig;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

public sealed class SecretIntakeTests : IDisposable
{
    private const string IntakePath = "/secret-intake";
    private const string CodeHeader = "X-Dg-Secret-Code";
    private const string StoreFailedText = "credential storage failed";

    private readonly CredentialsCliRig _rig = new();
    private readonly string _origin;

    public SecretIntakeTests() => _origin = $"http://127.0.0.1:{_rig.Rig.Port}";

    public void Dispose()
    {
        _rig.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private string Intake(string name = "db/pg1", string meta = """{"engine":"postgresql","host":"10.9.8.7","readOnly":"true"}""")
    {
        var answer = _rig.Call("intake", new JsonObject { ["name"] = name, ["meta"] = JsonNode.Parse(meta) });
        Assert.True(CredentialsCliRig.Ok(answer));
        var url = answer.GetProperty("value").GetProperty("url").GetString()!;
        return url[(url.IndexOf("#code=", StringComparison.Ordinal) + "#code=".Length)..];
    }

    private DaemonResponse Submit(string body, string? origin = "default", string? host = null) =>
        _rig.Rig.Request(
            "POST",
            IntakePath,
            body,
            Headers(origin == "default" ? _origin : origin),
            host: host
        );

    private DaemonResponse ReadName(string code, string? origin = null)
    {
        var headers = new Dictionary<string, string> { [CodeHeader] = code };
        if (origin is not null)
            headers["Origin"] = origin;
        return _rig.Rig.Request("GET", IntakePath, null, headers);
    }

    private static Dictionary<string, string> Headers(string? origin)
    {
        var headers = new Dictionary<string, string> { ["Content-Type"] = "application/json" };
        if (origin is not null)
            headers["Origin"] = origin;
        return headers;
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

    private static string Text(DaemonResponse response) => Encoding.UTF8.GetString(response.Body.Span);

    private static void AssertHardened(DaemonResponse response)
    {
        Assert.True(response.NoSniff);
        Assert.Contains(new KeyValuePair<string, string>("Cache-Control", "no-store"), response.Headers);
    }

    private JsonElement Stored(string name = "db/pg1") => _rig.Get(name).GetProperty("value");

    [Fact]
    public void Get_LiveCode_TellsOnlyTheNameAndLeavesTheCodeUsable()
    {
        var code = Intake();

        var first = ReadName(code);
        var second = ReadName(code);

        Assert.Equal(200, first.Status);
        Assert.StartsWith("application/json", first.ContentType, StringComparison.Ordinal);
        AssertHardened(first);
        Assert.Equal("""{"name":"db/pg1"}""", Text(first));
        Assert.Equal(Text(first), Text(second));
        Assert.DoesNotContain("postgresql", Text(second), StringComparison.Ordinal);
        Assert.DoesNotContain(_rig.Session.Token.Reveal(), Text(second), StringComparison.Ordinal);
        Assert.Equal(204, Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7"))).Status);
    }

    [Theory]
    [InlineData("nope")]
    [InlineData("")]
    public void Get_UnknownOrEmptyCode_Answers404WithTheNoSuchCodeText(string code)
    {
        Intake();

        var answer = ReadName(code);

        Assert.Equal(404, answer.Status);
        Assert.Equal("no such code", Text(answer));
        AssertHardened(answer);
    }

    [Fact]
    public void Get_ForeignOrigin_Answers400AndASpentCodeAnswers404()
    {
        var code = Intake();

        var foreign = ReadName(code, "https://evil.example");
        Assert.Equal(204, Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7"))).Status);
        var spent = ReadName(code);

        Assert.Equal(400, foreign.Status);
        Assert.Equal("refused", Text(foreign));
        Assert.Equal(404, spent.Status);
    }

    [Fact]
    public void Post_ValidCode_StoresTheValueUnderTheIntentNameAndMetaAndAnswers204WithNoBody()
    {
        const string value = "fixture-typed-password-9c41e7";
        var code = Intake();

        var answer = Submit(J(("code", code), ("value", value)));

        Assert.Equal(204, answer.Status);
        Assert.Equal(0, answer.Body.Length);
        AssertHardened(answer);
        var stored = Stored();
        Assert.Equal(value, stored.GetProperty("value").GetString());
        Assert.Equal("postgresql", stored.GetProperty("meta").GetProperty("engine").GetString());
        Assert.Equal("10.9.8.7", stored.GetProperty("meta").GetProperty("host").GetString());
    }

    [Fact]
    public void Post_SecondSubmitWithTheSameCode_Answers404AndKeepsTheFirstValue()
    {
        var code = Intake();
        Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7")));

        var again = Submit(J(("code", code), ("value", "fixture-second-value-77aa")));

        Assert.Equal(404, again.Status);
        Assert.Equal(404, ReadName(code).Status);
        Assert.Equal("fixture-typed-password-9c41e7", Stored().GetProperty("value").GetString());
    }

    [Theory]
    [InlineData("https://evil.example")]
    [InlineData("http://127.0.0.1:1")]
    [InlineData("null")]
    [InlineData(null)]
    public void Post_ForeignOrMissingOrigin_Answers400StoresNothingAndKeepsTheCode(string? origin)
    {
        var code = Intake();

        var answer = Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7")), origin);

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused", Text(answer));
        Assert.Equal(JsonValueKind.Null, Stored().ValueKind);
        Assert.Equal(204, Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7"))).Status);
    }

    [Fact]
    public void Post_NonLoopbackHost_Answers400AndStoresNothing()
    {
        var code = Intake();

        var answer = Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7")), host: "evil.example");

        Assert.Equal(400, answer.Status);
        Assert.Equal(JsonValueKind.Null, Stored().ValueKind);
    }

    [Fact]
    public void Post_CodeThatWasNeverMinted_Answers404AndStoresNothing()
    {
        Intake();

        var answer = Submit(J(("code", "never-minted"), ("value", "fixture-typed-password-9c41e7")));

        Assert.Equal(404, answer.Status);
        Assert.Equal("no such code", Text(answer));
        Assert.Equal(JsonValueKind.Null, Stored().ValueKind);
    }

    public static TheoryData<string, string> BadBodies => new()
    {
        { "{not json", "invalid JSON body" },
        { """{"value":"fixture-typed-password-9c41e7"}""", "refused: body must carry a code" },
        { """{"code":5,"value":"fixture-typed-password-9c41e7"}""", "refused: body must carry a code" },
        { """{"code":"","value":"fixture-typed-password-9c41e7"}""", "refused: body must carry a code" },
        { """{"code":"@@"}""", "refused: the value is empty or too large" },
        { """{"code":"@@","value":""}""", "refused: the value is empty or too large" },
        { """{"code":"@@","value":7}""", "refused: the value is empty or too large" },
        { "LARGE_VALUE", "refused: the value is empty or too large" },
    };

    [Theory]
    [MemberData(nameof(BadBodies))]
    public void Post_MalformedBody_Answers400AndKeepsTheCodeUsable(string body, string text)
    {
        var code = Intake();
        var sent = body == "LARGE_VALUE" ? J(("code", code), ("value", new string('x', 70_000))) : body.Replace("@@", code, StringComparison.Ordinal);

        var answer = Submit(sent);

        Assert.Equal(400, answer.Status);
        Assert.Equal(text, Text(answer));
        Assert.Equal(JsonValueKind.Null, Stored().ValueKind);
        Assert.Equal(204, Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7"))).Status);
    }

    [Fact]
    public void Post_BodyAboveTwiceTheValueCap_Answers413()
    {
        var code = Intake();

        var answer = Submit(J(("code", code), ("value", new string('x', 140_000))));

        Assert.Equal(413, answer.Status);
        Assert.Equal("refused: body is too large", Text(answer));
    }

    [Fact]
    public void Post_AfterThirtyAttempts_Answers429WithNoBodyReadAndStoresNothing()
    {
        var code = Intake();
        for (var attempt = 0; attempt < 30; attempt++)
            Assert.Equal(404, Submit(J(("code", "never-minted"), ("value", "fixture-typed-password-9c41e7"))).Status);
        var before = _rig.Rig.Effects.OfType<ReadBody>().Count();

        var answer = Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7")));

        Assert.Equal(429, answer.Status);
        Assert.Equal("too many requests", Text(answer));
        Assert.Equal(before, _rig.Rig.Effects.OfType<ReadBody>().Count());
        Assert.Equal(JsonValueKind.Null, Stored().ValueKind);
    }

    [Fact]
    public void Get_AfterThirtyRequestsOnItsLimiter_Answers429()
    {
        var code = Intake();
        for (var attempt = 0; attempt < 30; attempt++)
            Assert.Equal(200, ReadName(code).Status);

        Assert.Equal(429, ReadName(code).Status);
    }

    [Fact]
    public void Post_AfterNameLookupsSpendTheirCap_StillStoresTheValue()
    {
        var code = Intake();
        for (var attempt = 0; attempt < 31; attempt++)
            ReadName("never-minted");

        Assert.Equal(204, Submit(J(("code", code), ("value", "fixture-typed-password-9c41e7"))).Status);
    }

    [Fact]
    public void Get_CrossSiteFetch_Answers400()
    {
        var code = Intake();

        var answer = _rig.Rig.Request("GET", IntakePath, null, new Dictionary<string, string> { [CodeHeader] = code, ["Sec-Fetch-Site"] = "cross-site" });

        Assert.Equal(400, answer.Status);
    }

    [Fact]
    public void Post_StorageFailure_Answers500WithTheFixedTextAndKeepsTheCodeUsable()
    {
        const string value = "fixture-typed-password-9c41e7";
        var code = Intake();
        _rig.Rig.Fail = effect => effect is ICredentialsEffect;

        var failed = Submit(J(("code", code), ("value", value)));
        _rig.Rig.Fail = _ => false;
        var retried = Submit(J(("code", code), ("value", value)));
        var spent = Submit(J(("code", code), ("value", value)));

        Assert.Equal(500, failed.Status);
        Assert.Equal(StoreFailedText, Text(failed));
        Assert.DoesNotContain(value, Text(failed), StringComparison.Ordinal);
        Assert.Equal(204, retried.Status);
        Assert.Equal(404, spent.Status);
        Assert.Single(_rig.Credentials.List());
    }

    [Fact]
    public void Post_RefusedAtTheCodeCheck_StillNotesTheValueSoLogRedactionMasksIt()
    {
        const string value = "noted-refused-secret-5b0c93e1";

        Assert.Equal(404, Submit(J(("code", "never-minted"), ("value", value))).Status);

        var line = Redaction.Text($"submit failed for {value}");
        Assert.DoesNotContain(value, line, StringComparison.Ordinal);
        Assert.Contains("[redacted]", line, StringComparison.Ordinal);
    }

    [Fact]
    public void Post_RefusedAtTheCodeCheck_EmitsANoteSecretEffectAndNoLogLinePrintsTheValue()
    {
        const string value = "noted-unknown-code-secret-71d2e0aa";

        Assert.Equal(404, Submit(J(("code", "never-minted"), ("value", value))).Status);

        AssertNotedAndUnprinted(value);
    }

    [Fact]
    public void Post_RefusedForAMissingCode_EmitsANoteSecretEffectAndNoLogLinePrintsTheValue()
    {
        const string value = "noted-missing-code-secret-4c6f19b3";

        var answer = Submit(J(("value", value)));

        Assert.Equal(400, answer.Status);
        Assert.Equal("refused: body must carry a code", Text(answer));
        AssertNotedAndUnprinted(value);
    }

    private void AssertNotedAndUnprinted(string value)
    {
        Assert.Contains(_rig.Rig.Effects.OfType<NoteSecret>(), note => note.Value.Reveal() == value);
        Assert.All(_rig.Rig.LogLines.Concat(_rig.Rig.Log), line => Assert.DoesNotContain(value, line, StringComparison.Ordinal));
        Assert.DoesNotContain(value, Redaction.Text($"submit failed for {value}"), StringComparison.Ordinal);
    }

    [Fact]
    public void Post_Success_KeepsTheValueAndTheCodeOutOfEveryLogLine()
    {
        const string value = "noted-stored-secret-0a77c4d9";
        var code = Intake();
        Submit(J(("code", "never-minted"), ("value", value + "-refused")));
        Submit(J(("code", code), ("value", value)));

        var lines = _rig.Rig.LogLines.Concat(_rig.Rig.Log).ToList();

        Assert.All(lines, line => Assert.DoesNotContain(value, line, StringComparison.Ordinal));
        Assert.All(lines, line => Assert.DoesNotContain(code, line, StringComparison.Ordinal));
    }

    [Fact]
    public void Post_Success_LeavesNoPlaintextInTheCredentialsDatabaseFiles()
    {
        const string value = "plaintext-scan-secret-33f1b2c8";
        var code = Intake();
        Submit(J(("code", code), ("value", value)));
        SqliteConnection.ClearAllPools();

        foreach (var file in new[] { _rig.Credentials.DbPath, _rig.Credentials.DbPath + "-wal", _rig.Credentials.DbPath + "-shm" }.Where(File.Exists))
            Assert.False(SharedFile.ReadAllBytes(file).AsSpan().IndexOf(Encoding.UTF8.GetBytes(value)) >= 0, file);
    }

    [Fact]
    public void Post_TwoSubmits_MoveTheUpdatedAtWithoutListingTheValue()
    {
        const string value = "fixture-typed-password-9c41e7";
        Submit(J(("code", Intake()), ("value", value)));
        _rig.Rig.Now = _rig.Rig.Now.AddSeconds(5);
        Submit(J(("code", Intake()), ("value", value + "-again")));

        var list = _rig.Call("list");

        var entry = list.GetProperty("value").EnumerateArray().Single();
        Assert.Equal("2026-03-14T09:00:05.000Z", entry.GetProperty("updatedAt").GetString());
        Assert.DoesNotContain(value, list.GetRawText(), StringComparison.Ordinal);
    }
}
