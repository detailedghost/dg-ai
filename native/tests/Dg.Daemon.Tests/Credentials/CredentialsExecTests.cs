using Dg.Daemon.Tests.Rig;
using System.Security.Cryptography;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Process;
using Dg.Daemon.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Daemon.Tests.Credentials;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class CredentialsExecTests : IDisposable
{
    private const string Value = "fixture-exec-value-9c41e7";
    private const string PwName = "pw/example.org/login";

    private readonly CredentialsCliRig _rig = new();

    public void Dispose()
    {
        _rig.Dispose();
        SqliteConnection.ClearAllPools();
    }

    private static JsonObject ExecFields(string name, string env, string[] argv, string callerEnv = "{}", string cwd = "/tmp") =>
        (JsonObject)JsonNode.Parse($$$"""{"exec":{"bindings":[{"name":"{{{name}}}","env":"{{{env}}}"}],"argv":{{{Argv(argv)}}},"cwd":"{{{cwd}}}","env":{{{callerEnv}}}}}""")!;

    private static string Argv(string[] argv) => new JsonArray([.. argv.Select(arg => (JsonNode?)JsonValue.Create(arg))]).ToJsonString();

    private string Script(string name, string body)
    {
        var dir = Path.Combine(_rig.Credentials.Home.Root, "tools");
        Directory.CreateDirectory(dir);
        var path = Path.Combine(dir, name);
        File.WriteAllText(path, body);
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private void Allow(string path)
    {
        var hash = Convert.ToHexStringLower(SHA256.HashData(File.ReadAllBytes(path)));
        Directory.CreateDirectory(Path.GetDirectoryName(_rig.Credentials.Home.Paths.ExecAllowlistPath)!);
        File.WriteAllText(_rig.Credentials.Home.Paths.ExecAllowlistPath, $"{path} sha256={hash}\n");
    }

    private IReadOnlyList<SendFrame> OutputSends() =>
        [.. _rig.Rig.Effects.OfType<SendFrame>().Where(send => System.Text.Encoding.UTF8.GetString(send.Payload.Span).Contains("\"cli-credentials-exec-output\"", StringComparison.Ordinal))];

    private string Joined(string requestId, string stream) =>
        string.Concat(_rig.Outputs(_rig.Socket, requestId).Where(frame => frame.GetProperty("stream").GetString() == stream).Select(frame => frame.GetProperty("data").GetString()));

    [Fact]
    public async Task Exec_NonPwName_StreamsScrubbedOutputFramesAndAnswersTheExitCode()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);

        var fields = ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "printf 'v=%s' \"$PGPASSWORD\"; printf bad >&2; exit 4"]);
        var answer = await _rig.ExecAsync(fields);

        var requestId = answer.GetProperty("requestId").GetString()!;
        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal(4, answer.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.Equal("v=[redacted]", Joined(requestId, "stdout"));
        Assert.Equal("bad", Joined(requestId, "stderr"));
        Assert.All(_rig.Outputs(_rig.Socket, requestId), frame =>
        {
            Assert.Equal(_rig.Session.SessionId, frame.GetProperty("sessionId").GetString());
            Assert.DoesNotContain(Value, frame.GetRawText(), StringComparison.Ordinal);
        });
    }

    [Fact]
    public async Task Exec_OutputFrames_ArriveBeforeTheResultFrame()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "printf one"]));

        var types = _rig.Sockets.SentTypes(_rig.Socket).Where(type => type.StartsWith("cli-credentials", StringComparison.Ordinal)).ToList();
        Assert.True(CredentialsCliRig.Ok(answer));
        Assert.Equal("cli-credentials-result", types.Last());
        Assert.Contains("cli-credentials-exec-output", types);
    }

    [Fact]
    public async Task Exec_ProgramThatDoesNotStart_AnswersTheBunCouldNotStartText()
    {
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["/no/such/program"]));

        Assert.False(CredentialsCliRig.Ok(answer));
        Assert.Equal("Could not start /no/such/program.", CredentialsCliRig.Error(answer));
    }

    [Theory]
    [InlineData("db/missing", "K", "No credential named db/missing.")]
    [InlineData("db/short", "K", "The credential db/short is shorter than 4 characters, so its output cannot be scrubbed; exec refuses it.")]
    [InlineData("pw/example.org/login", "LD_PRELOAD", "credentials exec with pw/ values refuses to bind a loader, runtime or PATH variable.")]
    [InlineData("dg/plugin-approval-key", "K", CredentialsCliRig.ApprovalKeyRefused)]
    public async Task Exec_BindingThatCannotBeUsed_AnswersTheBunTextAndStartsNoChild(string name, string env, string error)
    {
        _rig.Set("db/short", "abc");
        _rig.Set(PwName, Value);

        var answer = await _rig.ExecAsync(ExecFields(name, env, ["/bin/true"]));

        Assert.Equal(error, CredentialsCliRig.Error(answer));
        Assert.Empty(_rig.Rig.Effects.OfType<StartChild>());
    }

    [Fact]
    public async Task Exec_ForAnExtensionOrAGrant_IsNotAllowedAndStartsNoChild()
    {
        _rig.Set("extension/x", Value);
        var page = _rig.Sockets.OpenExtension(_rig.Session);
        var (service, token) = _rig.OpenGrantSocket("extension");
        var fields = ExecFields("extension/x", "K", ["/bin/true"]);
        fields["grant"] = _rig.GrantAuth("extension", token);

        var fromExtension = await _rig.ExecAsync(ExecFields("extension/x", "K", ["/bin/true"]), page);
        var fromGrant = await _rig.ExecAsync(fields, service);

        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(fromExtension));
        Assert.Equal(CredentialsCliRig.NotAllowed, CredentialsCliRig.Error(fromGrant));
        Assert.Empty(_rig.Rig.Effects.OfType<StartChild>());
    }

    [Fact]
    public async Task Exec_PwNameWithNoAllowlist_IsRefusedAndStartsNoChild()
    {
        _rig.Set(PwName, Value);

        var answer = await _rig.ExecAsync(ExecFields(PwName, "PW_VALUE", ["/bin/true"]));

        Assert.StartsWith($"credentials exec runs commands with pw/ values only when {_rig.Credentials.Home.Paths.ExecAllowlistPath} lists them.", CredentialsCliRig.Error(answer), StringComparison.Ordinal);
        Assert.Empty(_rig.Rig.Effects.OfType<StartChild>());
    }

    [Fact]
    public async Task Exec_PinnedPwScript_RunsAPrivateCopyWithTheSealedEnvironment()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set(PwName, Value);
        var script = Script("env.sh", "#!/bin/sh\nenv\nfor p in \"$0\" \"$(dirname \"$0\")/..\"; do stat -c '%a' \"$p\" 2>/dev/null || stat -f '%Lp' \"$p\"; done\necho \"self=$0\"\n");
        Allow(script);

        var answer = await _rig.ExecAsync(ExecFields(PwName, "PW_VALUE", [script], """{"CALLER_MARKER":"leak-me","LANG":"C"}"""));

        var requestId = answer.GetProperty("requestId").GetString()!;
        var output = Joined(requestId, "stdout");
        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        var lines = output.Split('\n', StringSplitOptions.RemoveEmptyEntries);
        var names = lines.Where(line => line.Contains('=') && !line.StartsWith("self=", StringComparison.Ordinal)).Select(line => line.Split('=')[0]).ToHashSet(StringComparer.Ordinal);
        Assert.Contains("PW_VALUE", names);
        Assert.Contains("PATH", names);
        Assert.Contains("TMPDIR", names);
        Assert.Contains("LANG", names);
        Assert.DoesNotContain("CALLER_MARKER", names);
        Assert.DoesNotContain(names, name => name.StartsWith("DG_", StringComparison.Ordinal));
        Assert.Contains("500", lines);
        Assert.Contains("700", lines);
        var self = lines.Single(line => line.StartsWith("self=", StringComparison.Ordinal))["self=".Length..];
        Assert.NotEqual(script, self);
        Assert.StartsWith(Path.Combine(Path.GetTempPath(), "dg-exec-"), self, StringComparison.Ordinal);
        Assert.False(Directory.Exists(Path.GetDirectoryName(Path.GetDirectoryName(self))!), "the private copy outlived the exec");
    }

    [Fact]
    public async Task Exec_ValueSplitAcrossTwoOutputChunks_NeverShowsInAnyFrame()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "printf 'start fixture-exec'; sleep 0.4; printf -- '-value-9c41e7 end\\n'"]));

        var requestId = answer.GetProperty("requestId").GetString()!;
        Assert.Equal("start [redacted] end\n", Joined(requestId, "stdout"));
        Assert.All(_rig.Sockets.Sent(_rig.Socket), frame => Assert.DoesNotContain(Value, frame.GetRawText(), StringComparison.Ordinal));
    }

    [Fact]
    public async Task Exec_SocketClosedWhileTheChildRuns_SendsAKillAndTheGroupIsGoneInTheGraceWindow()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        var pids = Path.Combine(_rig.Credentials.Home.Root, "pids");
        var frame = _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"sleep 300 & echo \"$$ $!\" > {pids}; wait"]));
        _rig.Sockets.Frame(_rig.Socket, frame);
        Assert.True(await _rig.PumpUntilAsync(() => File.Exists(pids) && File.ReadAllText(pids).Trim().Split(' ').Length == 2, TimeSpan.FromSeconds(10)));
        var group = File.ReadAllText(pids).Trim().Split(' ').Select(int.Parse).ToArray();

        _rig.Cli.Close(_rig.Socket);

        Assert.NotEmpty(_rig.Rig.Effects.OfType<KillChild>());
        Assert.True(await _rig.PumpUntilAsync(() => group.All(pid => !ProcessAlive.Is(pid)), TimeSpan.FromSeconds(5)), "the child group outlived the socket close by more than the grace window");
    }

    [Fact]
    public async Task Exec_ChildThatExits_LeavesNoKillForALaterSocketClose()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "true"]));
        var kills = _rig.Rig.Effects.OfType<KillChild>().Count();

        _rig.Cli.Close(_rig.Socket);

        Assert.Equal(kills, _rig.Rig.Effects.OfType<KillChild>().Count());
    }

    [Fact]
    public async Task Exec_BareProgramWithNoPathInTheCallerEnvironment_RunsFromTheDaemonPath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["true"]));

        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal(0, answer.GetProperty("value").GetProperty("exitCode").GetInt32());
    }

    [Fact]
    public async Task Exec_CallerPathWithoutTheProgram_AnswersTheBunCouldNotStartText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["true"], """{"PATH":"/nonexistent"}"""));

        Assert.Equal("Could not start true.", CredentialsCliRig.Error(answer));
    }

    [Fact]
    public async Task Exec_RelativeProgram_ResolvesAgainstTheRequestCwd()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        var script = Script("relative.sh", "#!/bin/sh\necho relative\n");

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["./relative.sh"], cwd: Path.GetDirectoryName(script)!));

        var requestId = answer.GetProperty("requestId").GetString()!;
        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal("relative\n", Joined(requestId, "stdout"));
    }

    [Fact]
    public async Task Exec_TrueWithAnEmptyEnvAndABinding_RunsWithOnlyTheBoundKeyAndEndsInTheExitFrame()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["true"], "{}"));

        var start = _rig.Rig.Effects.OfType<StartChild>().Single();
        Assert.Equal(["PGPASSWORD"], start.Start.Environment!.Keys);
        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal(0, answer.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.Equal("cli-credentials-result", _rig.Sockets.SentTypes(_rig.Socket).Last(type => type.StartsWith("cli-credentials", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task Exec_CallerPathToAnExistingDirectoryWithoutTheProgram_AnswersTheBunCouldNotStartText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        _rig.Set("db/pg1", Value);
        var empty = Directory.CreateDirectory(Path.Combine(_rig.Credentials.Home.Root, "empty-path")).FullName;

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["true"], $$"""{"PATH":"{{empty}}"}"""));

        Assert.Equal("Could not start true.", CredentialsCliRig.Error(answer));
    }

    [Fact]
    public async Task Exec_ProgramFileThatIsNotExecutable_AnswersTheBunCouldNotStartText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX permissions");
        _rig.Set("db/pg1", Value);
        var script = Script("plain.sh", "#!/bin/sh\necho no\n");
        File.SetUnixFileMode(script, UnixFileMode.UserRead | UnixFileMode.UserWrite);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", [script]));

        Assert.Equal($"Could not start {script}.", CredentialsCliRig.Error(answer));
    }

    [Fact]
    public void Exec_OutputForAnUnknownExec_IsAckedAndSendsNoFrame()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var sends = _rig.Rig.Effects.OfType<SendFrame>().Count();

        _rig.Rig.Send(new ChildOutput("credentials-exec:never", ChildStream.Stdout, new byte[ChildInterpreter.OutputWindow * 64 * 1024]));

        Assert.Equal(sends, _rig.Rig.Effects.OfType<SendFrame>().Count());
        Assert.Contains(_rig.Rig.Effects.OfType<AckChildOutput>(), ack => ack.Key == "credentials-exec:never");
    }

    [Fact]
    public async Task Exec_ChildWithMoreOutputThanTheWindowWhenTheSocketCloses_ExitsAndLeavesNoExecBehind()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int total = 4 * 1024 * 1024;
        _rig.Set("db/pg1", Value);
        _rig.CompleteSends = false;
        _rig.Sockets.Frame(_rig.Socket, _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"head -c {total} /dev/zero | tr '\\0' x"])));
        Assert.True(await _rig.PumpUntilAsync(() => OutputSends().Count == ChildInterpreter.OutputWindow, TimeSpan.FromSeconds(10)));

        _rig.Cli.Close(_rig.Socket);
        _rig.CompleteSends = true;

        Assert.True(await _rig.PumpUntilAsync(() => _rig.Rig.State.Credentials.Execs.Count == 0, TimeSpan.FromSeconds(10)), "the exec never ended after its socket closed");
        Assert.True(OutputSends().Count <= ChildInterpreter.OutputWindow, $"{OutputSends().Count} output frames");
    }

    [Fact]
    public async Task Exec_SocketThatHoldsItsSends_HoldsTheChildAtTheOutputWindowUntilTheSendsComplete()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int total = 2 * 1024 * 1024;
        _rig.Set("db/pg1", Value);
        _rig.CompleteSends = false;
        var frame = _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"head -c {total} /dev/zero | tr '\\0' x"]));
        var requestId = frame["requestId"]!.GetValue<string>();
        _rig.Sockets.Frame(_rig.Socket, frame);
        Assert.True(await _rig.PumpUntilAsync(() => OutputSends().Count == ChildInterpreter.OutputWindow, TimeSpan.FromSeconds(10)));
        await _rig.PumpUntilAsync(() => false, TimeSpan.FromMilliseconds(300));

        Assert.Equal(ChildInterpreter.OutputWindow, OutputSends().Count);
        Assert.Single(_rig.Rig.State.Credentials.Execs);

        _rig.CompleteSends = true;
        var answer = await _rig.ResultWhenReadyAsync(_rig.Socket, requestId, TimeSpan.FromSeconds(20));

        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal(total, Joined(requestId, "stdout").Length);
    }

    [Fact]
    public async Task Exec_ChildWhoseDetachedGrandchildKeepsStdoutOpen_AnswersOnceTheChildExits()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "setsid");
        _rig.Set("db/pg1", Value);
        var frame = _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "setsid sleep 30 & echo $!"]));
        var requestId = frame["requestId"]!.GetValue<string>();
        _rig.Sockets.Frame(_rig.Socket, frame);
        var grandchild = 0;
        try
        {
            Assert.True(await _rig.PumpUntilAsync(() => Joined(requestId, "stdout").Contains('\n', StringComparison.Ordinal), TimeSpan.FromSeconds(5)));
            grandchild = int.Parse(Joined(requestId, "stdout").Trim(), System.Globalization.CultureInfo.InvariantCulture);

            var answer = await _rig.ResultWhenReadyAsync(_rig.Socket, requestId, TimeSpan.FromSeconds(6));

            Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
            Assert.Equal(0, answer.GetProperty("value").GetProperty("exitCode").GetInt32());
            Assert.Empty(_rig.Rig.State.Credentials.Execs);
            Assert.Equal(ChildInterpreter.DefaultGraceMs, _rig.Rig.Effects.OfType<StartChild>().Single().DrainGraceMs);
        }
        finally
        {
            if (grandchild > 0)
                ProcessLauncher.KillTree(grandchild, TimeSpan.Zero);
        }
    }

    [Fact]
    public async Task Exec_ChildWhoseDetachedGrandchildKeepsStdoutOpen_StillSendsTheOutputTheScrubberHeldBack()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "setsid");
        _rig.Set("db/pg1", Value);
        var pid = Path.Combine(_rig.Credentials.Home.Root, "grandchild");
        var frame = _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "setsid sleep 30 & echo $! > \"$1\"; printf fix", "sh", pid]));
        var requestId = frame["requestId"]!.GetValue<string>();
        _rig.Sockets.Frame(_rig.Socket, frame);
        try
        {
            var answer = await _rig.ResultWhenReadyAsync(_rig.Socket, requestId, TimeSpan.FromSeconds(10));

            Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
            Assert.Equal("fix", Joined(requestId, "stdout"));
        }
        finally
        {
            if (File.Exists(pid) && int.TryParse(File.ReadAllText(pid).Trim(), System.Globalization.CultureInfo.InvariantCulture, out var grandchild))
                ProcessLauncher.KillTree(grandchild, TimeSpan.Zero);
        }
    }

    [Fact]
    public async Task Exec_ChildThatWritesMuchOutputAndExits_LosesNoOutput()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int total = 8 * 1024 * 1024;
        _rig.Set("db/pg1", Value);

        var answer = await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"head -c {total} /dev/zero | tr '\\0' x; head -c {total} /dev/zero | tr '\\0' y >&2"]));

        var requestId = answer.GetProperty("requestId").GetString()!;
        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal(0, answer.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.Equal(new string('x', total), Joined(requestId, "stdout"));
        Assert.Equal(new string('y', total), Joined(requestId, "stderr"));
    }

    [Fact]
    public async Task Exec_ClientThatStopsReadingPastTheDrainGraceAfterTheChildExits_GetsAllTheOutput()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int window = ChildInterpreter.OutputWindow;
        var gate = Path.Combine(_rig.Credentials.Home.Root, "gate");
        _rig.Set("db/pg1", Value);
        _rig.CompleteSends = false;
        var frame = _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"i=1; while [ $i -le {window} ]; do printf x; while [ ! -e \"$1$i\" ]; do sleep 0.01; done; i=$((i+1)); done; printf rest; exit 3", "sh", gate]));
        var requestId = frame["requestId"]!.GetValue<string>();
        _rig.Sockets.Frame(_rig.Socket, frame);
        for (var sent = 1; sent <= window; sent++)
        {
            Assert.True(await _rig.PumpUntilAsync(() => OutputSends().Count == sent, TimeSpan.FromSeconds(10)), $"output frame {sent} never came");
            File.WriteAllText($"{gate}{sent}", "");
        }
        Assert.True(await _rig.PumpUntilAsync(() => _rig.Rig.Messages.OfType<ChildWaited>().Any(), TimeSpan.FromSeconds(10)), "the child never exited");
        await _rig.PumpUntilAsync(() => false, TimeSpan.FromMilliseconds(2 * ChildInterpreter.DefaultGraceMs + 1000));
        Assert.Single(_rig.Rig.State.Credentials.Execs);

        _rig.CompleteSends = true;
        var answer = await _rig.ResultWhenReadyAsync(_rig.Socket, requestId, TimeSpan.FromSeconds(10));

        Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
        Assert.Equal(3, answer.GetProperty("value").GetProperty("exitCode").GetInt32());
        Assert.Equal(new string('x', window) + "rest", Joined(requestId, "stdout"));
    }

    [Theory]
    [InlineData("exec yes")]
    [InlineData("while :; do echo y; sleep 0.1; done")]
    [InlineData("while :; do dd if=/dev/zero bs=16384 count=1 2>/dev/null; sleep 1; done")]
    public async Task Exec_ChildWhoseDetachedGrandchildNeverStopsWriting_StillAnswers(string writer)
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "setsid");
        _rig.Set("db/pg1", Value);
        var pid = Path.Combine(_rig.Credentials.Home.Root, "grandchild");
        var frame = _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "setsid sh -c \"$2\" & echo $! > \"$1\"", "sh", pid, writer]));
        var requestId = frame["requestId"]!.GetValue<string>();
        _rig.Sockets.Frame(_rig.Socket, frame);
        try
        {
            var answer = await _rig.ResultWhenReadyAsync(_rig.Socket, requestId, TimeSpan.FromSeconds(20));

            Assert.True(CredentialsCliRig.Ok(answer), answer.GetRawText());
            Assert.NotEmpty(Joined(requestId, "stdout"));
            Assert.Empty(_rig.Rig.State.Credentials.Execs);
        }
        finally
        {
            if (File.Exists(pid) && int.TryParse(File.ReadAllText(pid).Trim(), System.Globalization.CultureInfo.InvariantCulture, out var grandchild))
                ProcessLauncher.KillTree(grandchild, TimeSpan.Zero);
        }
    }

    [Fact]
    public async Task Exec_OutputFrames_CarryANegativeCompletionKeyThatTheSocketsAreaNeverAwaits()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        _rig.CompleteSends = false;

        await _rig.ExecAsync(ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "printf one; printf two >&2"]));

        Assert.NotEmpty(OutputSends());
        Assert.All(OutputSends(), send => Assert.True(send.CompletionKey < 0, $"completion key {send.CompletionKey}"));
        Assert.Empty(_rig.Rig.State.Sockets.Awaited);
    }

    [Fact]
    public async Task Exec_SendCompletedForAnOutputFrame_AcksTheRunningChild()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        _rig.CompleteSends = false;
        _rig.Sockets.Frame(_rig.Socket, _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", "printf one; sleep 300"])));
        Assert.True(await _rig.PumpUntilAsync(() => OutputSends().Count == 1, TimeSpan.FromSeconds(10)));
        var key = OutputSends()[0].CompletionKey!.Value;
        var child = _rig.Rig.Effects.OfType<StartChild>().Single().Key;

        _rig.Rig.Send(new SendCompleted(key));

        Assert.Equal(child, Assert.Single(_rig.Rig.Effects.OfType<AckChildOutput>()).Key);
    }

    [Fact]
    public async Task Exec_OutputAfterTheSocketCloses_IsAckedAndSendsNoFrame()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        var pids = Path.Combine(_rig.Credentials.Home.Root, "pids");
        _rig.Sockets.Frame(_rig.Socket, _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"echo $$ > {pids}; sleep 300"])));
        Assert.True(await _rig.PumpUntilAsync(() => File.Exists(pids) && File.ReadAllText(pids).Trim().Length > 0, TimeSpan.FromSeconds(10)));
        var child = _rig.Rig.Effects.OfType<StartChild>().Single().Key;
        _rig.Cli.Close(_rig.Socket);
        var sends = _rig.Rig.Effects.OfType<SendFrame>().Count();

        _rig.Rig.Send(new ChildOutput(child, ChildStream.Stdout, "late"u8.ToArray()));

        Assert.Equal(sends, _rig.Rig.Effects.OfType<SendFrame>().Count());
        Assert.Contains(_rig.Rig.Effects.OfType<AckChildOutput>(), ack => ack.Key == child);
    }

    [Fact]
    public async Task Exec_EmptyOutputForALiveExec_IsAckedOnceAndSendsNoFrame()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _rig.Set("db/pg1", Value);
        var pids = Path.Combine(_rig.Credentials.Home.Root, "pids");
        _rig.Sockets.Frame(_rig.Socket, _rig.Frame("exec", ExecFields("db/pg1", "PGPASSWORD", ["/bin/sh", "-c", $"echo $$ > {pids}; sleep 300"])));
        Assert.True(await _rig.PumpUntilAsync(() => File.Exists(pids) && File.ReadAllText(pids).Trim().Length > 0, TimeSpan.FromSeconds(10)));
        var child = _rig.Rig.Effects.OfType<StartChild>().Single().Key;
        var sends = _rig.Rig.Effects.OfType<SendFrame>().Count();
        var acks = _rig.Rig.Effects.OfType<AckChildOutput>().Count(ack => ack.Key == child);

        _rig.Rig.Send(new ChildOutput(child, ChildStream.Stdout, Array.Empty<byte>()) { RawBytes = 1 });

        Assert.Equal(sends, _rig.Rig.Effects.OfType<SendFrame>().Count());
        Assert.Equal(acks + 1, _rig.Rig.Effects.OfType<AckChildOutput>().Count(ack => ack.Key == child));
    }
}
