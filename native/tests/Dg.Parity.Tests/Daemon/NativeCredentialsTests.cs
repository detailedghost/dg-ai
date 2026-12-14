using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Phone.Keys;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeCredentialsTests
{
    private const string NotAllowed = "Credential request not allowed for this caller.";
    private const string Value = "fixture-frame-credential-4e8a1c";
    private const string ExecValue = "fixture-exec-value-9c41e7";
    private const string PwName = "pw/example.org/login";

    private static void Linux() => Assert.SkipUnless(OperatingSystem.IsLinux(), "the harness needs /proc and a POSIX shell");

    private static JsonObject Obj(string json) => (JsonObject)JsonNode.Parse(json)!;

    private static async Task<NativeDaemonSession> StartAsync(NativeHome home)
    {
        var session = await NativeDaemonSession.StartAsync(home);
        Assert.Equal(Path.GetFullPath(session.Daemon.Install), session.Daemon.ExePath());
        return session;
    }

    private static string WriteScript(NativeHome home, string name, string body)
    {
        var dir = Path.Combine(home.Root, "tools");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, name);
        File.WriteAllText(path, body);
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private static void Allow(NativeHome home, params string[] lines)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.ExecAllowlistPath)!);
        File.WriteAllText(home.Paths.ExecAllowlistPath, string.Join('\n', lines) + "\n");
    }

    private static string Pin(string path) =>
        $"{path} sha256={Convert.ToHexStringLower(System.Security.Cryptography.SHA256.HashData(File.ReadAllBytes(path)))}";

    private static JsonObject ExecFields(string name, string env, string[] argv, string callerEnv = """{"CALLER_MARKER":"leak-me"}""") =>
        Obj($$$"""{"exec":{"bindings":[{"name":"{{{name}}}","env":"{{{env}}}"}],"argv":{{{Argv(argv)}}},"cwd":"/tmp","env":{{{callerEnv}}}}}""");

    private static string Body(string code, string value) => new JsonObject { ["code"] = code, ["value"] = value }.ToJsonString();

    private static string Argv(string[] argv) => new JsonArray([.. argv.Select(arg => (JsonNode?)JsonValue.Create(arg))]).ToJsonString();

    private static bool Alive(int pid)
    {
        try
        {
            var stat = File.ReadAllText($"/proc/{pid}/stat");
            return stat[(stat.LastIndexOf(')') + 2)..][0] != 'Z';
        }
        catch (IOException)
        {
            return false;
        }
    }

    private static async Task<bool> WaitUntilAsync(Func<bool> condition, TimeSpan limit)
    {
        var deadline = DateTime.UtcNow + limit;
        while (DateTime.UtcNow < deadline)
        {
            if (condition())
                return true;
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
        return condition();
    }

    [Fact]
    public async Task GrantCredentialStore_PhoneFriendGrantOnANativeDaemon_ReadsTheStoredCredential()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        Assert.True((await daemon.SetAsync("phone-friend/default/nostr-key", "nsec1fixture-number-key")).GetProperty("ok").GetBoolean());
        await daemon.GrantTokenAsync("phone-friend");

        var read = await new GrantCredentialStore(home.Paths).GetAsync("Phone-Friend/Default/Nostr-Key", TestContext.Current.CancellationToken);
        var names = await new GrantCredentialStore(home.Paths).ListNamesAsync(TestContext.Current.CancellationToken);

        Assert.Equal("nsec1fixture-number-key", read);
        Assert.Equal(["phone-friend/default/nostr-key"], names);
    }

    [Fact]
    public async Task GrantCredentialStore_ReadOutsideThePrefix_IsRefusedWithoutTheValue()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("other/secret", "fixture-other-value-1234");
        await daemon.GrantTokenAsync("phone-friend");

        var thrown = await Assert.ThrowsAnyAsync<Exception>(async () =>
            await new GrantCredentialStore(home.Paths).GetAsync("other/secret", TestContext.Current.CancellationToken));

        Assert.DoesNotContain("fixture-other-value-1234", thrown.Message, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Frames_SetGetListDeleteOnANativeDaemon_AnswerLikeBunAndLeaveTheValueOutOfLogAndDatabase()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);

        var set = await daemon.SetAsync("consumer/example", Value, """{"provider":"example"}""");
        var get = await daemon.CallAsync("get", Obj("""{"name":"Consumer/Example"}"""));
        var list = await daemon.CallAsync("list");
        var deleted = await daemon.CallAsync("delete", Obj("""{"name":"consumer/example"}"""));

        Assert.True(set.GetProperty("ok").GetBoolean());
        Assert.Equal(daemon.SessionId, set.GetProperty("sessionId").GetString());
        Assert.Equal(Value, get.GetProperty("value").GetProperty("value").GetString());
        Assert.DoesNotContain(Value, list.GetRawText(), StringComparison.Ordinal);
        Assert.True(deleted.GetProperty("value").GetBoolean());
        Assert.DoesNotContain(Value, daemon.ReadLog(), StringComparison.Ordinal);
        foreach (var file in Directory.GetFiles(home.Paths.DaemonDir, "*.db*"))
            Assert.False(File.ReadAllBytes(file).AsSpan().IndexOf(Encoding.UTF8.GetBytes(Value)) >= 0, file);
    }

    [Fact]
    public async Task Frames_AGrantForPrefixA_CannotReadOutsideItAndTheReplyIsTheNotAllowedText()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("a/x", "fixture-a-x-1111");
        await daemon.SetAsync("b/z", "fixture-b-z-2222");
        var token = await daemon.GrantTokenAsync("a");
        using var socket = await daemon.OpenGrantSocketAsync("a", token);

        var answer = await GrantCallAsync(socket, "get", $$$"""{"name":"b/z","grant":{"prefix":"a","token":"{{{token}}}"}}""");

        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(NotAllowed, answer.GetProperty("error").GetString());
        Assert.DoesNotContain("fixture-b-z-2222", answer.GetRawText(), StringComparison.Ordinal);
    }

    private static async Task<JsonElement> GrantCallAsync(System.Net.WebSockets.ClientWebSocket socket, string operation, string extra)
    {
        var text = $$"""{"type":"cli-credentials-request","requestId":"grant-1","operation":"{{operation}}",{{extra[1..^1]}}}""";
        await socket.SendAsync(Encoding.UTF8.GetBytes(text), System.Net.WebSockets.WebSocketMessageType.Text, true, TestContext.Current.CancellationToken);
        var buffer = new byte[64 * 1024];
        var received = await socket.ReceiveAsync(buffer, TestContext.Current.CancellationToken);
        return JsonDocument.Parse(buffer.AsMemory(0, received.Count)).RootElement.Clone();
    }

    [Fact]
    public async Task ServiceApi_StatusContentTypeAndBodyRows_MatchTheBunTable()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("a/x", "fixture-value-a-x-31f9", """{"tag":"a/x"}""");
        await daemon.SetAsync("b/z", "fixture-value-b-z-5e6a");
        var token = await daemon.GrantTokenAsync("a");
        Dictionary<string, string> Headers(params (string, string)[] extra)
        {
            var headers = new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "a", ["X-Dg-Grant-Token"] = token };
            foreach (var (name, value) in extra)
                headers[name] = value;
            return headers;
        }
        const string notAllowed = """{"ok":false,"error":"Credential request not allowed for this caller."}""";
        var rows = new (string Label, string Method, string? Body, Dictionary<string, string> Headers, string? ContentType, int Status, string MediaType, string? Expected)[]
        {
            ("wrong method", "GET", null, Headers(), "application/json", 404, "text/plain", "not found"),
            ("browser Origin", "POST", """{"operation":"list"}""", Headers(("Origin", "https://evil.example")), "application/json", 400, "text/plain", "refused: the service API rejects a browser Origin"),
            ("missing header", "POST", """{"operation":"list"}""", new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "a" }, "application/json", 401, "application/json", notAllowed),
            ("wrong token", "POST", """{"operation":"list"}""", Headers(("X-Dg-Grant-Token", "wrong-token")), "application/json", 401, "application/json", notAllowed),
            ("wrong content type", "POST", """{"operation":"list"}""", Headers(), "text/plain", 415, "text/plain", "Content-Type must be application/json"),
            ("bad body", "POST", "[]", Headers(), "application/json", 400, "application/json", """{"ok":false,"error":"request body must be a JSON object"}"""),
            ("too large body", "POST", $$"""{"operation":"list","pad":"{{new string('x', 70 * 1024)}}"}""", Headers(), "application/json", 413, "application/json", """{"ok":false,"error":"request body is too large"}"""),
            ("unknown operation", "POST", """{"operation":"frobnicate"}""", Headers(), "application/json", 403, "application/json", notAllowed),
            ("name outside the prefix", "POST", """{"operation":"get","name":"b/z"}""", Headers(), "application/json", 403, "application/json", notAllowed),
            ("refresh", "POST", """{"operation":"refresh","name":"a/x","job":"no-such-job"}""", Headers(), "application/json", 403, "application/json", notAllowed),
            ("get below the prefix", "POST", """{"operation":"get","name":"a/missing"}""", Headers(), "application/json", 200, "application/json", """{"ok":true,"value":null}"""),
        };

        foreach (var row in rows)
        {
            var (status, contentType, body, raw) = await daemon.HttpAsync(row.Method, "/service-api/v1/credentials", row.Body, row.Headers, row.ContentType);

            Assert.True(status == row.Status, $"{row.Label}: status {status} body {body}");
            Assert.StartsWith(row.MediaType, contentType, StringComparison.Ordinal);
            if (row.Expected is not null)
                Assert.True(body == row.Expected, $"{row.Label}: body {body}");
            Assert.Equal("nosniff", raw.Headers.GetValues("X-Content-Type-Options").Single());
            raw.Dispose();
        }
    }

    [Fact]
    public async Task ServiceApi_ListWithAValidGrant_ReturnsOnlyNamesBelowThePrefixAndNothingOfTheRequestEchoes()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("a/x", "fixture-value-a-x-31f9");
        await daemon.SetAsync("ab/x", "fixture-value-ab-x-90d1");
        var token = await daemon.GrantTokenAsync("a");
        const string marker = "echo-marker-5b0c93e1";

        var list = await daemon.HttpAsync("POST", "/service-api/v1/credentials", """{"operation":"list"}""", new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "a", ["X-Dg-Grant-Token"] = token });
        var echo = await daemon.HttpAsync("POST", "/service-api/v1/credentials", $$"""{"operation":"get","name":5,"extra":"{{marker}}"}""", new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "a", ["X-Dg-Grant-Token"] = token, ["X-Marker"] = marker });

        using var body = JsonDocument.Parse(list.Body);
        Assert.Equal(["a/x"], body.RootElement.GetProperty("value").EnumerateArray().Select(entry => entry.GetProperty("name").GetString()));
        Assert.DoesNotContain(marker, echo.Body, StringComparison.OrdinalIgnoreCase);
        var log = daemon.ReadLog();
        Assert.DoesNotContain(marker, log, StringComparison.OrdinalIgnoreCase);
        Assert.DoesNotContain(token, log, StringComparison.Ordinal);
        Assert.DoesNotContain("fixture-value-a-x-31f9", log, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SecretIntake_PostWithTheMintedCode_StoresTheValueAndAnswers204WhileTheLogHoldsNeitherValueNorCode()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        const string value = "fixture-typed-password-9c41e7";
        var intake = await daemon.CallAsync("intake", Obj("""{"name":"db/pg1","meta":{"engine":"postgresql"}}"""));
        var url = intake.GetProperty("value").GetProperty("url").GetString()!;
        var code = url[(url.IndexOf("#code=", StringComparison.Ordinal) + "#code=".Length)..];
        var origin = $"http://127.0.0.1:{daemon.Port}";
        Assert.Equal($"{origin}/secret#code={code}", url);

        var name = await daemon.HttpAsync("GET", "/secret-intake", null, new Dictionary<string, string> { ["X-Dg-Secret-Code"] = code });
        var refused = await daemon.HttpAsync("POST", "/secret-intake", Body("never-minted", value + "-refused"), new Dictionary<string, string> { ["Origin"] = origin });
        var foreign = await daemon.HttpAsync("POST", "/secret-intake", Body(code, value), new Dictionary<string, string> { ["Origin"] = "https://evil.example" });
        var stored = await daemon.HttpAsync("POST", "/secret-intake", Body(code, value), new Dictionary<string, string> { ["Origin"] = origin });
        var spent = await daemon.HttpAsync("POST", "/secret-intake", Body(code, value), new Dictionary<string, string> { ["Origin"] = origin });
        var get = await daemon.CallAsync("get", Obj("""{"name":"db/pg1"}"""));

        Assert.Equal((200, """{"name":"db/pg1"}"""), (name.Status, name.Body));
        Assert.Equal((404, "no such code"), (refused.Status, refused.Body));
        Assert.Equal((400, "refused"), (foreign.Status, foreign.Body));
        Assert.Equal((204, ""), (stored.Status, stored.Body));
        Assert.Equal(404, spent.Status);
        Assert.Equal(value, get.GetProperty("value").GetProperty("value").GetString());
        Assert.Equal("postgresql", get.GetProperty("value").GetProperty("meta").GetProperty("engine").GetString());
        var log = daemon.ReadLog();
        Assert.DoesNotContain(value, log, StringComparison.Ordinal);
        Assert.DoesNotContain(code, log, StringComparison.Ordinal);
    }

    [Fact]
    public async Task SecretIntake_ThirtyRefusedPosts_ThenALiveCodeAnswers429AndStoresNothing()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        var intake = await daemon.CallAsync("intake", Obj("""{"name":"db/pg1","meta":{}}"""));
        var url = intake.GetProperty("value").GetProperty("url").GetString()!;
        var code = url[(url.IndexOf("#code=", StringComparison.Ordinal) + "#code=".Length)..];
        var headers = new Dictionary<string, string> { ["Origin"] = $"http://127.0.0.1:{daemon.Port}" };
        for (var attempt = 0; attempt < 30; attempt++)
            Assert.Equal(404, (await daemon.HttpAsync("POST", "/secret-intake", """{"code":"never-minted","value":"fixture-typed-password-9c41e7"}""", headers)).Status);

        var limited = await daemon.HttpAsync("POST", "/secret-intake", Body(code, "fixture-typed-password-9c41e7"), headers);
        var stored = await daemon.CallAsync("get", Obj("""{"name":"db/pg1"}"""));

        Assert.Equal((429, "too many requests"), (limited.Status, limited.Body));
        Assert.Equal(JsonValueKind.Null, stored.GetProperty("value").ValueKind);
    }

    [Fact]
    public async Task ApprovalSign_OnANativeDaemon_SignsWithAKeyMadeAtFirstUseAndVerifyAcceptsTheMac()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        var fields = Obj("""{"purpose":"approval","fields":["demo","skill","https://example.org/demo.git","commit","0123","aa","aa"]}""");

        var signed = await daemon.CallAsync("approval-sign", fields);
        var mac = signed.GetProperty("value").GetString()!;
        fields["mac"] = mac;
        var verified = await daemon.CallAsync("approval-verify", fields);
        var key = await daemon.CallAsync("get", Obj("""{"name":"dg/plugin-approval-key"}"""));

        Assert.Matches("^[0-9a-f]{64}$", mac);
        Assert.True(verified.GetProperty("value").GetBoolean());
        Assert.Equal("The plugin approval key never leaves the daemon; ask the daemon to sign or verify instead.", key.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Exec_NonPwName_RunsWithOnlyTheCallerEnvironmentAndScrubsTheValue()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("db/pg1", ExecValue);

        var frame = daemon.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "/usr/bin/env; printf 'value=%s\\n' \"$PGPASSWORD\""]));
        await daemon.SendAsync(frame);
        var result = await daemon.ResultAsync(frame["requestId"]!.GetValue<string>());

        var requestId = frame["requestId"]!.GetValue<string>();
        var output = daemon.Output(requestId, "stdout");
        Assert.True(result.GetProperty("ok").GetBoolean(), result.GetRawText());
        Assert.Equal(0, result.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.DoesNotContain(ExecValue, output, StringComparison.Ordinal);
        Assert.Contains("value=[redacted]", output, StringComparison.Ordinal);
        Assert.Contains("CALLER_MARKER=leak-me", output, StringComparison.Ordinal);
        Assert.DoesNotContain("DG_", output, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Exec_OutputLargerThanTheOutputWindow_ArrivesWholeBeforeTheResult()
    {
        Linux();
        const int total = 2 * 1024 * 1024;
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("db/pg1", ExecValue);

        var frame = daemon.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"head -c {total} /dev/zero | tr '\\0' x"]));
        await daemon.SendAsync(frame);
        var result = await daemon.ResultAsync(frame["requestId"]!.GetValue<string>());

        var requestId = frame["requestId"]!.GetValue<string>();
        Assert.True(result.GetProperty("ok").GetBoolean(), result.GetRawText());
        Assert.Equal(0, result.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.Equal(total, daemon.Output(requestId, "stdout").Length);
        Assert.True(daemon.OutputFrames(requestId) > Dg.Daemon.Runtime.ChildInterpreter.OutputWindow, $"only {daemon.OutputFrames(requestId)} output frames");
    }

    [Fact]
    public async Task Exec_ValueSplitAcrossTwoOutputChunks_IsScrubbedAndTheExitCodeIsReturned()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync(PwName, ExecValue);
        var script = WriteScript(home, "split.sh", "#!/bin/sh\nprintf 'start fixture-exec'\nsleep 0.4\nprintf -- '-value-9c41e7 end\\n'\nexit 3\n");
        Allow(home, Pin(script));

        var frame = daemon.Frame("exec", ExecFields(PwName, "PW_VALUE", [script]));
        await daemon.SendAsync(frame);
        var result = await daemon.ResultAsync(frame["requestId"]!.GetValue<string>());

        var requestId = frame["requestId"]!.GetValue<string>();
        Assert.True(result.GetProperty("ok").GetBoolean(), result.GetRawText());
        Assert.Equal(3, result.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.Equal("start [redacted] end\n", daemon.Output(requestId, "stdout"));
        Assert.All(daemon.Seen, frameSeen => Assert.DoesNotContain(ExecValue, frameSeen.GetRawText(), StringComparison.Ordinal));
    }

    [Fact]
    public async Task Exec_PwName_RunsWithTheSealedEnvironmentOnly()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync(PwName, ExecValue);
        var script = WriteScript(home, "env.sh", "#!/bin/sh\nenv\n");
        Allow(home, Pin(script));

        var frame = daemon.Frame("exec", ExecFields(PwName, "PW_VALUE", [script], """{"CALLER_MARKER":"leak-me","LANG":"C"}"""));
        await daemon.SendAsync(frame);
        await daemon.ResultAsync(frame["requestId"]!.GetValue<string>());

        var names = daemon.Output(frame["requestId"]!.GetValue<string>(), "stdout").Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(line => line.Split('=')[0]).ToHashSet(StringComparer.Ordinal);
        Assert.Contains("PW_VALUE", names);
        Assert.Contains("LANG", names);
        Assert.Contains("PATH", names);
        Assert.Contains("TMPDIR", names);
        Assert.DoesNotContain("CALLER_MARKER", names);
        Assert.DoesNotContain(names, name => name.StartsWith("DG_", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Exec_NoAllowlistFile_IsRefusedWithTheWrapperHintAndStartsNoChild()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync(PwName, ExecValue);
        var marker = Path.Combine(home.Root, "ran");
        var script = WriteScript(home, "touch.sh", $"#!/bin/sh\ntouch {marker}\n");

        var answer = await daemon.CallAsync("exec", ExecFields(PwName, "PW_VALUE", [script]));

        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.StartsWith($"credentials exec runs commands with pw/ values only when {home.Paths.ExecAllowlistPath} lists them.", answer.GetProperty("error").GetString(), StringComparison.Ordinal);
        Assert.False(File.Exists(marker));
    }

    [Fact]
    public async Task Exec_FifoAsTheAllowlistFile_IsRefusedWithoutBlockingTheDaemon()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync(PwName, ExecValue);
        var script = WriteScript(home, "fifo.sh", "#!/bin/sh\necho hi\n");
        Directory.CreateDirectory(Path.GetDirectoryName(home.Paths.ExecAllowlistPath)!);
        using (var made = System.Diagnostics.Process.Start("mkfifo", [home.Paths.ExecAllowlistPath])!)
            await made.WaitForExitAsync(TestContext.Current.CancellationToken);

        var answer = await daemon.CallAsync("exec", ExecFields(PwName, "PW_VALUE", [script]));
        var health = await daemon.HttpAsync("GET", "/healthz");

        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(200, health.Status);
    }

    [Fact]
    public async Task Exec_FifoAsTheExecutable_IsRefusedWithoutBlockingTheDaemon()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync(PwName, ExecValue);
        var fifo = Path.Combine(home.Root, "tools", "pipe-tool");
        Directory.CreateDirectory(Path.GetDirectoryName(fifo)!);
        using (var made = System.Diagnostics.Process.Start("mkfifo", [fifo])!)
            await made.WaitForExitAsync(TestContext.Current.CancellationToken);
        Allow(home, fifo);

        var answer = await daemon.CallAsync("exec", ExecFields(PwName, "PW_VALUE", [fifo]));
        var health = await daemon.HttpAsync("GET", "/healthz");

        Assert.False(answer.GetProperty("ok").GetBoolean());
        Assert.Equal(200, health.Status);
    }

    [Theory]
    [InlineData("db/missing", "No credential named db/missing.")]
    [InlineData("db/short", "The credential db/short is shorter than 4 characters, so its output cannot be scrubbed; exec refuses it.")]
    public async Task Exec_BindingThatCannotBeUsed_AnswersTheBunText(string name, string error)
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("db/short", "abc");

        var answer = await daemon.CallAsync("exec", ExecFields(name, "K", ["/bin/true"]));

        Assert.Equal(error, answer.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Exec_PwValueBoundToALoaderVariable_IsRefused()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync(PwName, ExecValue);

        var answer = await daemon.CallAsync("exec", ExecFields(PwName, "LD_PRELOAD", ["/bin/true"]));

        Assert.Equal("credentials exec with pw/ values refuses to bind a loader, runtime or PATH variable.", answer.GetProperty("error").GetString());
    }

    [Fact]
    public async Task Exec_SocketClosedWhileTheChildRuns_KillsTheWholeGroupWithinTheGraceWindow()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("db/pg1", ExecValue);
        var pidFile = Path.Combine(home.Root, "child.pids");
        var script = WriteScript(home, "sleeper.sh", $"#!/bin/sh\nsleep 300 &\necho \"$$ $!\" > {pidFile}\nwait\n");
        var frame = daemon.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", script]));

        await daemon.SendAsync(frame);
        Assert.True(await WaitUntilAsync(() => File.Exists(pidFile) && File.ReadAllText(pidFile).Trim().Split(' ').Length == 2, TimeSpan.FromSeconds(10)));
        var pids = File.ReadAllText(pidFile).Trim().Split(' ').Select(int.Parse).ToArray();
        Assert.All(pids, pid => Assert.True(Alive(pid)));

        await daemon.CloseCliAsync();

        Assert.True(await WaitUntilAsync(() => pids.All(pid => !Alive(pid)), TimeSpan.FromSeconds(5)), "the child group outlived the socket by more than the grace window");
    }

    [Fact]
    public async Task Exec_KillWithAChildThatIgnoresSigterm_ReachesSigkillAfterTheGrace()
    {
        Linux();
        using var home = new NativeHome();
        await using var daemon = await StartAsync(home);
        await daemon.SetAsync("db/pg1", ExecValue);
        var pidFile = Path.Combine(home.Root, "stubborn.pid");
        var script = WriteScript(home, "stubborn.sh", $"#!/bin/sh\ntrap '' TERM\necho $$ > {pidFile}\nwhile :; do sleep 1; done\n");
        var frame = daemon.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", script]));
        await daemon.SendAsync(frame);
        Assert.True(await WaitUntilAsync(() => File.Exists(pidFile) && File.ReadAllText(pidFile).Trim().Length > 0, TimeSpan.FromSeconds(10)));
        var pid = int.Parse(File.ReadAllText(pidFile).Trim());
        var closedAt = DateTime.UtcNow;

        await daemon.CloseCliAsync();

        Assert.True(await WaitUntilAsync(() => !Alive(pid), TimeSpan.FromSeconds(6)));
        Assert.True(DateTime.UtcNow - closedAt >= TimeSpan.FromMilliseconds(1500), "SIGKILL came before the 2,000 ms grace");
    }
}
