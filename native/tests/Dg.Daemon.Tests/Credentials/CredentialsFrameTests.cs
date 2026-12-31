using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Daemon.Sessions;
using Dg.Daemon.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class CredentialsFrameTests : IDisposable
{
    private const string Value = "fixture-frame-credential-4e8a1c";
    private const string KeyHex = "a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5a5";
    private const string ApprovalMac = "165967ba71f50881b7080ddded27ba503282ecccf2db725b073ade694736ae26";

    private static readonly JsonObject ApprovalFields = Obj("""{"purpose":"approval","fields":["demo","skill","https://example.org/demo.git","commit","0123","aa","aa"]}""");

    private readonly CredentialsCliRig _rig = new();

    public void Dispose()
    {
        _rig.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private static JsonObject Obj(string json) => (JsonObject)JsonNode.Parse(json)!;

    private static string Dump(JsonElement element) => element.GetRawText();

    private IEnumerable<string> LogText() => _rig.Rig.LogLines.Concat(_rig.Rig.Log);

    [Fact]
    public void SetGetListDelete_OverTheSessionSocket_RoundTripWithoutLoggingTheValue()
    {
        var meta = Obj("""{"provider":"example","expiresAt":"2030-01-01T00:00:00Z"}""");

        var set = _rig.Set("consumer/example", Value, meta);
        var get = _rig.Get("Consumer/Example");
        var missing = _rig.Get("consumer/missing");
        var list = _rig.Call("list");
        var deleted = _rig.Call("delete", Obj("""{"name":"consumer/example"}"""));
        var deletedAgain = _rig.Call("delete", Obj("""{"name":"consumer/example"}"""));

        Assert.True(CredentialsCliRig.Ok(set));
        Assert.Equal(_rig.Session.SessionId, set.GetProperty("sessionId").GetString());
        Assert.Equal(Value, get.GetProperty("value").GetProperty("value").GetString());
        Assert.Equal("example", get.GetProperty("value").GetProperty("meta").GetProperty("provider").GetString());
        Assert.Equal("2026-03-14T09:00:00.000Z", get.GetProperty("value").GetProperty("updatedAt").GetString());
        Assert.Equal(JsonValueKind.Null, missing.GetProperty("value").ValueKind);
        Assert.Equal(["consumer/example"], list.GetProperty("value").EnumerateArray().Select(entry => entry.GetProperty("name").GetString()));
        Assert.DoesNotContain(Value, Dump(list), StringComparison.Ordinal);
        Assert.True(deleted.GetProperty("value").GetBoolean());
        Assert.False(deletedAgain.GetProperty("value").GetBoolean());
        Assert.All(LogText(), line => Assert.DoesNotContain(Value, line, StringComparison.Ordinal));
    }

    [Fact]
    public void Set_MetaThatLooksSecret_AnswersTheValidatorTextWithoutEchoingTheValue()
    {
        var answer = _rig.Set("consumer/example", Value, Obj($$"""{"apiToken":"{{Value}}"}"""));

        Assert.False(CredentialsCliRig.Ok(answer));
        Assert.Equal("credential meta.apiToken looks secret; store secrets only as the credential value", CredentialsCliRig.Error(answer));
        Assert.DoesNotContain(Value, Dump(answer), StringComparison.Ordinal);
        Assert.All(LogText(), line => Assert.DoesNotContain(Value, line, StringComparison.Ordinal));
    }

    [Fact]
    public void Request_OnADeadSession_IsNotAllowed()
    {
        var ghost = _rig.Sockets.OpenCli(new Capability("ghost-session", new Dg.Core.Credentials.Secret("ghost-token")));

        var answer = _rig.Call("list", socket: ghost);

        Assert.False(CredentialsCliRig.Ok(answer));
        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(answer));
        Assert.Equal("ghost-session", answer.GetProperty("sessionId").GetString());
    }

    [Fact]
    public void Request_OnASocketWithNoCapabilityAndNoGrant_IsNotAllowedWithTheTransportErrorSessionId()
    {
        var bare = _rig.Sockets.OpenCli(null);

        var answer = _rig.Call("list", socket: bare);

        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(answer));
        Assert.Equal("transport-error", answer.GetProperty("sessionId").GetString());
    }

    [Fact]
    public void Request_OnALocalPageSocket_IsNotAllowedForEveryOperation()
    {
        var page = _rig.Sockets.OpenPage(_rig.Session);

        foreach (var operation in new[] { "list", "grant-list" })
            Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(_rig.Call(operation, socket: page)));
        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(_rig.Get("a/b", page)));
    }

    [Fact]
    public void Request_OnAnUnconnectedExtensionSocket_IsNotAllowed()
    {
        var page = _rig.Sockets.OpenExtension();

        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(_rig.Call("list", socket: page)));
    }

    [Fact]
    public void Request_FromAnAuthenticatedExtension_ReadsOnlyUnderTheExtensionPrefix()
    {
        _rig.Set("extension/example", "fixture-extension/example");
        _rig.Set("consumer/example", "fixture-consumer/example");
        var page = _rig.Sockets.OpenExtension(_rig.Session);

        var list = _rig.Call("list", socket: page);
        var get = _rig.Get("extension/example", page);

        Assert.Equal(["extension/example"], list.GetProperty("value").EnumerateArray().Select(entry => entry.GetProperty("name").GetString()));
        Assert.Equal("fixture-extension/example", get.GetProperty("value").GetProperty("value").GetString());
        foreach (var fields in new[]
        {
            ("get", """{"name":"consumer/example"}"""),
            ("get", """{"name":"extensionx/example"}"""),
            ("set", """{"name":"extension/new","value":"fixture","meta":{}}"""),
            ("delete", """{"name":"extension/example"}"""),
            ("grant", """{"prefix":"extension"}"""),
        })
            Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(_rig.Call(fields.Item1, Obj(fields.Item2), page)));
    }

    [Fact]
    public void Request_FromAnOpenExtensionSocketAfterThePinIsCleared_IsNotAllowed()
    {
        _rig.Set("consumer/example", "fixture-consumer/example");
        var page = _rig.Sockets.OpenExtension(_rig.Session);
        _rig.Sockets.Rig.PinnedOrigin = null;

        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(_rig.Call("list", socket: page)));
    }

    [Fact]
    public void Get_SealedPwName_IsRefusedWithTheSealedTextButStillListed()
    {
        _rig.Set("pw/live.com/owa-auth", Value);

        var get = _rig.Get("PW/live.com/owa-auth");
        var list = _rig.Call("list");

        Assert.Equal(CredentialsCliRig.SealedGet, CredentialsCliRig.Error(get));
        Assert.Contains("pw/live.com/owa-auth", Dump(list), StringComparison.Ordinal);
        Assert.DoesNotContain(Value, Dump(get) + Dump(list), StringComparison.Ordinal);
    }

    [Fact]
    public void ApprovalKey_ForSetGetIntakeAndExec_IsRefusedWithTheKeyText()
    {
        _rig.Call("approval-sign", ApprovalFields);
        var exec = Obj("""{"exec":{"bindings":[{"name":"dg/plugin-approval-key","env":"K"}],"argv":["/bin/true"],"cwd":"/tmp","env":{}}}""");

        foreach (var (operation, fields) in new (string, JsonObject)[]
        {
            ("get", Obj("""{"name":"dg/plugin-approval-key"}""")),
            ("get", Obj("""{"name":"DG/PLUGIN-APPROVAL-KEY"}""")),
            ("set", Obj($$$"""{"name":"dg/plugin-approval-key","value":"{{{new string('f', 64)}}}","meta":{}}""")),
            ("intake", Obj("""{"name":"dg/plugin-approval-key","meta":{}}""")),
            ("exec", exec),
        })
        {
            var answer = _rig.Call(operation, fields);

            Assert.False(CredentialsCliRig.Ok(answer), operation);
            Assert.Equal(CredentialsCliRig.ApprovalKeyRefused, CredentialsCliRig.Error(answer));
        }
    }

    [Fact]
    public void ApprovalSign_FirstUse_MakesTheKeyAndNeverReturnsIt()
    {
        var missing = _rig.Call("approval-verify", Obj($$"""{"purpose":"approval","fields":{{ApprovalFields["fields"]!.ToJsonString()}},"mac":"{{new string('a', 64)}}"}"""));
        Assert.False(missing.GetProperty("value").GetBoolean());
        Assert.Empty(_rig.Call("list").GetProperty("value").EnumerateArray());

        var signed = _rig.Call("approval-sign", ApprovalFields);
        var again = _rig.Call("approval-sign", ApprovalFields);

        var mac = signed.GetProperty("value").GetString()!;
        Assert.Matches("^[0-9a-f]{64}$", mac);
        Assert.Equal(mac, again.GetProperty("value").GetString());
        var listed = _rig.Call("list").GetProperty("value").EnumerateArray().Single();
        Assert.Equal(CredentialsCliRig.ApprovalKey, listed.GetProperty("name").GetString());
        Assert.Equal(["meta", "name", "updatedAt"], listed.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.DoesNotContain(_rig.Credentials.Get(CredentialsCliRig.ApprovalKey)!.Value.Reveal(), Dump(signed) + Dump(again), StringComparison.Ordinal);
    }

    [Fact]
    public void ApprovalSign_StoredKey_GivesTheBunMacAndVerifyAcceptsIt()
    {
        _rig.Credentials.Set(CredentialsCliRig.ApprovalKey, KeyHex);

        var signed = _rig.Call("approval-sign", ApprovalFields);
        var verified = _rig.Call("approval-verify", Obj($$"""{"purpose":"approval","fields":{{ApprovalFields["fields"]!.ToJsonString()}},"mac":"{{ApprovalMac}}"}"""));
        var changed = _rig.Call("approval-verify", Obj($$"""{"purpose":"approval","fields":["x","skill","https://example.org/demo.git","commit","0123","aa","aa"],"mac":"{{ApprovalMac}}"}"""));

        Assert.Equal(ApprovalMac, signed.GetProperty("value").GetString());
        Assert.True(verified.GetProperty("value").GetBoolean());
        Assert.False(changed.GetProperty("value").GetBoolean());
    }

    [Fact]
    public void ApprovalSign_StatcachePurpose_GivesTheBunMac()
    {
        _rig.Credentials.Set(CredentialsCliRig.ApprovalKey, KeyHex);

        var signed = _rig.Call("approval-sign", Obj("""{"purpose":"statcache","fields":["tree","1700000000000","digest"]}"""));

        Assert.Equal("1cd63b523e50f554ae4639bc0900f8b8952f908109276317baa3fd3de4ecefe7", signed.GetProperty("value").GetString());
    }

    [Fact]
    public void Delete_ApprovalKey_RotatesItSoEarlierApprovalsFailVerification()
    {
        var mac = _rig.Call("approval-sign", ApprovalFields).GetProperty("value").GetString()!;
        var verify = Obj($$"""{"purpose":"approval","fields":{{ApprovalFields["fields"]!.ToJsonString()}},"mac":"{{mac}}"}""");
        Assert.True(_rig.Call("approval-verify", verify).GetProperty("value").GetBoolean());

        Assert.True(_rig.Call("delete", Obj("""{"name":"dg/plugin-approval-key"}""")).GetProperty("value").GetBoolean());

        Assert.False(_rig.Call("approval-verify", verify).GetProperty("value").GetBoolean());
        Assert.NotEqual(mac, _rig.Call("approval-sign", ApprovalFields).GetProperty("value").GetString());
    }

    [Fact]
    public void ApprovalOperations_ForAGrantOrAnExtension_AreNotAllowed()
    {
        _rig.Call("approval-sign", ApprovalFields);
        var (service, token) = _rig.OpenGrantSocket("dg");
        var auth = _rig.GrantAuth("dg", token);
        var page = _rig.Sockets.OpenExtension(_rig.Session);

        foreach (var body in new[]
        {
            Obj("""{"purpose":"approval","fields":["demo","skill","https://example.org/demo.git","commit","0123","aa","aa"]}"""),
        })
        {
            var sign = _rig.Call("approval-sign", Merge(body, auth), service);
            Assert.False(CredentialsCliRig.Ok(sign));
            Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(_rig.Call("approval-sign", body, page)));
        }
        var get = _rig.Call("get", Merge(Obj("""{"name":"dg/plugin-approval-key"}"""), auth), service);
        Assert.False(CredentialsCliRig.Ok(get));
        Assert.Equal(CredentialsCliRig.ApprovalKeyRefused, CredentialsCliRig.Error(get));
    }

    [Fact]
    public void ApprovalSign_FieldWithANulByte_AnswersTheValidatorText()
    {
        var answer = _rig.Call("approval-sign", Obj("""{"purpose":"approval","fields":["demo","skill","a\u0000b","commit","0123","aa","aa"]}"""));

        Assert.False(CredentialsCliRig.Ok(answer));
        Assert.Equal("credentials CLI request.fields must hold strings with no NUL byte and at most 8192 bytes each", CredentialsCliRig.Error(answer));
    }

    [Fact]
    public void Grant_Prefix_WritesA0600TokenFileIn0700DirectoryAndReturnsOnlyThePath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX modes");

        var granted = _rig.Call("grant", Obj("""{"prefix":"My-Service"}"""));

        var tokenPath = Path.Combine(_rig.GrantsDir, "my-service.token");
        Assert.Equal(tokenPath, granted.GetProperty("value").GetProperty("path").GetString());
        Assert.Equal("my-service", granted.GetProperty("value").GetProperty("prefix").GetString());
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(tokenPath));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(_rig.GrantsDir));
        var token = File.ReadAllText(tokenPath).Trim();
        Assert.DoesNotContain(token, Dump(granted), StringComparison.Ordinal);
        Assert.True(_rig.Credentials.VerifyGrant("my-service", token));
        Assert.All(LogText(), line => Assert.DoesNotContain(token, line, StringComparison.Ordinal));
    }

    [Fact]
    public void Grant_Repeated_RotatesTheTokenAndTheOldOneStopsWorking()
    {
        _rig.Call("grant", Obj("""{"prefix":"svc"}"""));
        var first = File.ReadAllText(Path.Combine(_rig.GrantsDir, "svc.token")).Trim();

        _rig.Call("grant", Obj("""{"prefix":"svc"}"""));

        var second = File.ReadAllText(Path.Combine(_rig.GrantsDir, "svc.token")).Trim();
        Assert.NotEqual(first, second);
        Assert.False(_rig.Credentials.VerifyGrant("svc", first));
        Assert.True(_rig.Credentials.VerifyGrant("svc", second));
    }

    [Fact]
    public void Grant_UnwritableGrantsDirectory_AnswersTheStorageTextAndLeavesTheRowRotated()
    {
        File.WriteAllText(_rig.GrantsDir, "a regular file where the directory belongs");

        var answer = _rig.Call("grant", Obj("""{"prefix":"svc"}"""));

        Assert.False(CredentialsCliRig.Ok(answer));
        Assert.Equal(CredentialsCliRig.StorageFailed, CredentialsCliRig.Error(answer));
        Assert.Equal(["svc"], _rig.Credentials.Grants().Select(grant => grant.Prefix));
    }

    [Fact]
    public void Revoke_Prefix_RemovesTheTokenFileThenTheRow()
    {
        _rig.Call("grant", Obj("""{"prefix":"svc"}"""));
        var tokenPath = Path.Combine(_rig.GrantsDir, "svc.token");
        Assert.True(File.Exists(tokenPath));

        var revoked = _rig.Call("revoke", Obj("""{"prefix":"svc"}"""));
        var again = _rig.Call("revoke", Obj("""{"prefix":"svc"}"""));

        Assert.True(revoked.GetProperty("value").GetBoolean());
        Assert.False(again.GetProperty("value").GetBoolean());
        Assert.False(File.Exists(tokenPath));
        Assert.Empty(_rig.Credentials.Grants());
    }

    [Fact]
    public void GrantList_AfterAGrantUse_ShowsLastUsedAtAndNoToken()
    {
        var (service, token) = _rig.OpenGrantSocket("svc");
        _rig.Credentials.Set("svc/x", Value);
        _rig.Call("list", Merge(new JsonObject(), _rig.GrantAuth("svc", token)), service);

        var grants = _rig.Call("grant-list");

        var entry = grants.GetProperty("value").EnumerateArray().Single();
        Assert.Equal("svc", entry.GetProperty("prefix").GetString());
        Assert.NotEqual(JsonValueKind.Null, entry.GetProperty("lastUsedAt").ValueKind);
        Assert.DoesNotContain(token, Dump(grants), StringComparison.Ordinal);
    }

    [Fact]
    public void GrantSocket_ForPrefixA_CannotReadOutsideThePrefix()
    {
        foreach (var name in new[] { "a/x", "a/y", "ab/x", "b/z" })
            _rig.Set(name, $"fixture-{name}");
        var (service, token) = _rig.OpenGrantSocket("a");
        var auth = _rig.GrantAuth("a", token);

        var list = _rig.Call("list", Merge(new JsonObject(), auth), service);
        var inside = _rig.Call("get", Merge(Obj("""{"name":"a/x"}"""), auth), service);

        Assert.Equal(["a/x", "a/y"], list.GetProperty("value").EnumerateArray().Select(entry => entry.GetProperty("name").GetString()));
        Assert.Equal("fixture-a/x", inside.GetProperty("value").GetProperty("value").GetString());
        foreach (var (operation, fields) in new (string, string)[]
        {
            ("get", """{"name":"b/z"}"""),
            ("get", """{"name":"ab/x"}"""),
            ("get", """{"name":"a"}"""),
            ("set", """{"name":"a/new","value":"v","meta":{}}"""),
            ("delete", """{"name":"a/x"}"""),
            ("grant-list", "{}"),
            ("grant", """{"prefix":"a"}"""),
            ("intake", """{"name":"a/i","meta":{}}"""),
        })
        {
            var answer = _rig.Call(operation, Merge(Obj(fields), auth), service);

            Assert.False(CredentialsCliRig.Ok(answer), operation);
            Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(answer));
            Assert.DoesNotContain("fixture-b/z", Dump(answer), StringComparison.Ordinal);
        }
    }

    [Fact]
    public void GrantSocket_WrongOrAlteredToken_IsNotAllowedAndWritesNoLastUsedAt()
    {
        _rig.Set("a/x", Value);
        var (service, token) = _rig.OpenGrantSocket("a");
        var openedAt = Assert.Single(_rig.Credentials.Grants()).LastUsedAt;
        _rig.Rig.Now = _rig.Rig.Now.AddMinutes(5);

        var altered = _rig.Call("list", Obj($$$"""{"grant":{"prefix":"a","token":"{{{token}}}x"}}"""), service);
        var otherPrefix = _rig.Call("list", Obj($$$"""{"grant":{"prefix":"b","token":"{{{token}}}"}}"""), service);

        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(altered));
        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(otherPrefix));
        Assert.Equal(openedAt, Assert.Single(_rig.Credentials.Grants()).LastUsedAt);
    }

    [Fact]
    public void GrantSocket_SealedAndApprovalNames_AreRefusedWithTheirOwnTexts()
    {
        _rig.Set("pw/live.com/owa-auth", Value);
        _rig.Call("approval-sign", ApprovalFields);
        var (pw, pwToken) = _rig.OpenGrantSocket("pw");
        var (dg, dgToken) = _rig.OpenGrantSocket("dg");

        var sealedGet = _rig.Call("get", Merge(Obj("""{"name":"pw/live.com/owa-auth"}"""), _rig.GrantAuth("pw", pwToken)), pw);
        var keyGet = _rig.Call("get", Merge(Obj("""{"name":"dg/plugin-approval-key"}"""), _rig.GrantAuth("dg", dgToken)), dg);
        var pwList = _rig.Call("list", Merge(new JsonObject(), _rig.GrantAuth("pw", pwToken)), pw);

        Assert.Equal(CredentialsCliRig.SealedGet, CredentialsCliRig.Error(sealedGet));
        Assert.Equal(CredentialsCliRig.ApprovalKeyRefused, CredentialsCliRig.Error(keyGet));
        Assert.Equal(["pw/live.com/owa-auth"], pwList.GetProperty("value").EnumerateArray().Select(entry => entry.GetProperty("name").GetString()));
    }

    [Fact]
    public void Upgrade_WithBothGrantHeadersAndNoSessionId_IsAcceptedAndGetsNoSessionCapability()
    {
        _rig.Call("grant", Obj("""{"prefix":"svc"}"""));
        var token = File.ReadAllText(Path.Combine(_rig.GrantsDir, "svc.token")).Trim();

        var opened = _rig.Cli.TryOpen(null, null, extra: new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "svc", ["X-Dg-Grant-Token"] = token });

        Assert.NotNull(opened.SocketId);
        Assert.True(opened.Answer.UpgradeToWebSocket);
        Assert.Empty(_rig.Rig.State.Sockets.Get(opened.SocketId.Value)!.Capabilities);
        Assert.NotNull(Assert.Single(_rig.Credentials.Grants()).LastUsedAt);
    }

    [Fact]
    public void Upgrade_WithAGrantAndASessionIdHeader_FallsBackToTheSessionCheck()
    {
        _rig.Call("grant", Obj("""{"prefix":"svc"}"""));
        var token = File.ReadAllText(Path.Combine(_rig.GrantsDir, "svc.token")).Trim();

        var opened = _rig.Cli.TryOpen("any-session", "wrong-token", extra: new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "svc", ["X-Dg-Grant-Token"] = token });

        Assert.Null(opened.SocketId);
        Assert.Equal(401, opened.Answer.Status);
    }

    [Fact]
    public void Upgrade_WithAWrongGrantToken_IsRefusedWithTheCapabilityText()
    {
        _rig.Call("grant", Obj("""{"prefix":"svc"}"""));

        var opened = _rig.Cli.TryOpen(null, null, extra: new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "svc", ["X-Dg-Grant-Token"] = "wrong-fixture-token" });

        Assert.Null(opened.SocketId);
        Assert.Equal(401, opened.Answer.Status);
        Assert.Equal(CliRig.RefusedCapability, SessionRig.Text(opened.Answer));
    }

    [Fact]
    public void Intake_Name_AnswersALoopbackUrlWithTheCodeAndAHundredTwentySecondExpiry()
    {
        var answer = _rig.Call("intake", Obj("""{"name":"db/pg1","meta":{"engine":"postgresql","host":"10.9.8.7"}}"""));

        var reply = answer.GetProperty("value");
        Assert.Matches(UrlPattern(_rig.Rig.Port), reply.GetProperty("url").GetString()!);
        Assert.Equal("2026-03-14T09:02:00.000Z", reply.GetProperty("expiresAt").GetString());
        var text = Dump(answer);
        Assert.DoesNotContain(_rig.Session.Token.Reveal(), text, StringComparison.Ordinal);
        Assert.DoesNotContain("10.9.8.7", text, StringComparison.Ordinal);
    }

    [Fact]
    public void Intake_TwoCalls_MintDifferentCodes()
    {
        var one = _rig.Call("intake", Obj("""{"name":"db/pg1","meta":{}}""")).GetProperty("value").GetProperty("url").GetString();
        var two = _rig.Call("intake", Obj("""{"name":"db/pg1","meta":{}}""")).GetProperty("value").GetProperty("url").GetString();

        Assert.NotEqual(one, two);
    }

    [Theory]
    [InlineData("""{"name":"bad name","meta":{}}""")]
    [InlineData("""{"name":"db/pg1","meta":{"password":"fixture-secret-value"}}""")]
    [InlineData("""{"name":"db/pg1"}""")]
    [InlineData("""{"name":"db/pg1","meta":{},"value":"fixture-typed-password-9c41e7"}""")]
    public void Intake_BadRequest_IsRefusedAndMintsNothing(string fields)
    {
        var answer = _rig.Call("intake", Obj(fields));

        Assert.False(CredentialsCliRig.Ok(answer));
        Assert.DoesNotContain("fixture-typed-password-9c41e7", Dump(answer), StringComparison.Ordinal);
        Assert.DoesNotContain("fixture-secret-value", Dump(answer), StringComparison.Ordinal);
    }

    [Fact]
    public void StoreFailure_ForEveryOperation_AnswersOnlyTheStorageText()
    {
        _rig.Rig.Fail = effect => effect is ICredentialsEffect;
        var calls = new (string, string)[]
        {
            ("set", $$$"""{"name":"a/b","value":"{{{Value}}}","meta":{}}"""),
            ("get", """{"name":"a/b"}"""),
            ("list", "{}"),
            ("delete", """{"name":"a/b"}"""),
            ("grant", """{"prefix":"svc"}"""),
            ("revoke", """{"prefix":"svc"}"""),
            ("grant-list", "{}"),
            ("approval-sign", ApprovalFields.ToJsonString()),
        };

        foreach (var (operation, fields) in calls)
        {
            var answer = _rig.Call(operation, Obj(fields));

            Assert.False(CredentialsCliRig.Ok(answer), operation);
            Assert.Equal(CredentialsCliRig.StorageFailed, CredentialsCliRig.Error(answer));
            Assert.DoesNotContain(Value, Dump(answer), StringComparison.Ordinal);
        }
    }

    [Fact]
    public void ResultFrame_ForARequest_CarriesTheSameMembersAsTheBunFrame()
    {
        var answer = _rig.Set("a/b", Value);

        Assert.Equal(["ok", "requestId", "sessionId", "type", "value"], answer.EnumerateObject().Select(property => property.Name).Order(StringComparer.Ordinal));
        Assert.Equal("cli-credentials-result", answer.GetProperty("type").GetString());
    }

    private static JsonObject Merge(JsonObject fields, JsonObject auth)
    {
        var merged = (JsonObject)fields.DeepClone();
        merged["grant"] = auth.DeepClone();
        return merged;
    }

    private static Regex UrlPattern(int port) => new($@"^http://127\.0\.0\.1:{port}/secret#code=[A-Za-z0-9_-]{{32,}}$", RegexOptions.CultureInvariant);
}
