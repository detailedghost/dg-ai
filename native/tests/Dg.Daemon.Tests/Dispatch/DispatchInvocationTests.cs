using System.Runtime.Versioning;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Core.Process;
using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

[UnsupportedOSPlatform("windows")]
public sealed class DispatchInvocationTests : IDisposable
{
    private const string ProbeName = "DG_DISPATCH_PROBE_VARIABLE";
    private const string Marker = "marker-4d2c91";
    private readonly DispatchRig _rig;

    public DispatchInvocationTests()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX executables");
        _rig = new DispatchRig();
    }

    public void Dispose() => _rig.Dispose();

    private static JsonObject Params(string name, string value) => new() { [name] = value };

    private static string ErrorOf(JsonElement result) => result.GetProperty("error").GetString()!;

    private string Echo()
    {
        var script = _rig.Script("tool", "printf 'out:%s' \"$*\"");
        _rig.Publish(DispatchRig.Entry("Tool", script, ["{msg}"], ["msg"]));
        return script;
    }

    private async Task<JsonElement> InvokeAsync(string label, JsonObject? parameters = null, int index = 0)
    {
        _rig.Invoke(label, parameters);
        return await _rig.ResultAsync(index);
    }

    [Fact]
    public async Task Invoke_PublishedCommand_RunsTheManifestArgvWithOneSeparatorAndAnswersWithItsStdout()
    {
        var script = Echo();

        var result = await InvokeAsync("Tool", Params("msg", "hello"));

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal("out:-- hello", result.GetProperty("output").GetString());
        var start = Assert.Single(_rig.Starts).Start;
        Assert.Equal(script, start.Program);
        Assert.Equal(["--", "hello"], start.Arguments);
        Assert.Equal(_rig.Cwd, start.Cwd);
    }

    [Fact]
    public async Task Invoke_TwoPlaceholders_InsertsTheSeparatorOneTime()
    {
        var script = _rig.Script("tool", "printf '%s|' \"$@\"");
        _rig.Publish(DispatchRig.Entry("Tool", script, ["{a}", "fixed", "{b}"], ["a", "b"]));

        await InvokeAsync("Tool", new JsonObject { ["a"] = "one", ["b"] = "two" });

        Assert.Equal(["--", "one", "fixed", "two"], Assert.Single(_rig.Starts).Start.Arguments);
    }

    [Fact]
    public async Task Invoke_ChildEnvironment_HoldsOnlyTheAllowlistedDaemonVariables()
    {
        Environment.SetEnvironmentVariable(ProbeName, "must-not-leak");
        try
        {
            var script = _rig.Script("tool", "env");
            _rig.Publish(DispatchRig.Entry("Tool", script));

            var result = await InvokeAsync("Tool");

            var names = result.GetProperty("output").GetString()!.Split('\n', StringSplitOptions.RemoveEmptyEntries).Select(line => line.Split('=')[0]).ToList();
            Assert.DoesNotContain(ProbeName, names);
            var allowed = EnvAllowlist.BuildAllowedEnv(new Dictionary<string, string?> { ["PATH"] = "p", ["HOME"] = "h", ["LANG"] = "l", ["TZ"] = "t", [ProbeName] = "x" }, windows: false).Keys;
            Assert.All(names.Where(name => name is not ("PWD" or "SHLVL" or "_" or "OLDPWD" or "__CF_USER_TEXT_ENCODING")), name => Assert.Contains(name, allowed));
        }
        finally
        {
            Environment.SetEnvironmentVariable(ProbeName, null);
        }
    }

    [Fact]
    public async Task Invoke_ParamBeginningWithADash_IsRefusedAndNothingStarts()
    {
        Echo();

        var result = await InvokeAsync("Tool", Params("msg", "--force"));

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("param \"msg\" begins with a dash — refusing to risk option injection", ErrorOf(result));
        Assert.Empty(_rig.Starts);
    }

    [Theory]
    [InlineData("number")]
    [InlineData("missing")]
    public async Task Invoke_ParamThatIsNotAString_IsRefusedWithTheBunText(string kind)
    {
        Echo();
        var parameters = kind == "number" ? new JsonObject { ["msg"] = 7 } : new JsonObject();

        var result = await InvokeAsync("Tool", parameters);

        Assert.Equal("param \"msg\" was not supplied as a string", ErrorOf(result));
        Assert.Empty(_rig.Starts);
    }

    [Fact]
    public async Task Invoke_UnknownLabel_AnswersTheBunText()
    {
        Echo();

        var result = await InvokeAsync("Other");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("no published command named \"Other\" for this session", ErrorOf(result));
    }

    [Fact]
    public async Task Invoke_SessionThatIsNoLongerActive_AnswersTheBunText()
    {
        Echo();
        _rig.Rig.Patch(state => state with { Sessions = state.Sessions with { Records = [] } });

        var result = await InvokeAsync("Tool", Params("msg", "x"));

        Assert.Equal("session is no longer active", ErrorOf(result));
    }

    [Fact]
    public async Task Invoke_RetainedClosedSession_IsRefusedAndStartsNoChild()
    {
        Echo();
        _rig.Cli.CloseSession(_rig.Session);

        var result = await InvokeAsync("Tool", Params("msg", "x"));

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("session is no longer active", ErrorOf(result));
        Assert.Empty(_rig.Starts);
    }

    [Fact]
    public async Task Invoke_ActiveSession_IsAcceptedAndStartsTheChild()
    {
        Echo();

        var result = await InvokeAsync("Tool", Params("msg", "x"));

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Single(_rig.Starts);
    }

    [Fact]
    public async Task Invoke_WorkingDirectoryThatWasRemoved_AnswersTheBunText()
    {
        Echo();
        Directory.Delete(_rig.Cwd);

        var result = await InvokeAsync("Tool", Params("msg", "x"));

        Assert.Equal($"session working directory no longer exists: {_rig.Cwd}", ErrorOf(result));
        Assert.Empty(_rig.Starts);
    }

    [Fact]
    public async Task Invoke_ExecutableThatWentStale_AnswersTheLabelAndTheVerdictReason()
    {
        var script = Echo();
        File.Delete(script);

        var result = await InvokeAsync("Tool", Params("msg", "x"));

        var reason = ExecutableCheck.Verdict(script, ExecutableCheck.Lookup(script, $"{_rig.Bin}:/usr/bin:/bin"));
        Assert.NotNull(reason);
        Assert.Equal($"command \"Tool\" {reason}", ErrorOf(result));
        Assert.Empty(_rig.Starts);
    }

    [Fact]
    public async Task Invoke_ExecutableThatNowResolvesToAForbiddenInterpreter_AnswersTheLabelAndTheVerdictReason()
    {
        var script = Echo();
        File.Delete(script);
        File.CreateSymbolicLink(script, "/bin/sh");

        var result = await InvokeAsync("Tool", Params("msg", "x"));

        var reason = ExecutableCheck.Verdict(script, ExecutableCheck.Lookup(script, $"{_rig.Bin}:/usr/bin:/bin"));
        Assert.Contains("forbidden shell or script host", reason, StringComparison.Ordinal);
        Assert.Equal($"command \"Tool\" {reason}", ErrorOf(result));
        Assert.Empty(_rig.Starts);
    }

    [Fact]
    public async Task Invoke_ProgramThatCannotBeExecuted_AnswersExecutableNotFoundAtSpawn()
    {
        var path = Path.Combine(_rig.Bin, "tool");
        File.WriteAllText(path, "#!/nonexistent/interpreter\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        _rig.Publish(DispatchRig.Entry("Tool", path));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal($"executable not found (ENOENT): {path}", ErrorOf(result));
        Assert.Equal(0, _rig.Rig.State.Dispatch.DaemonInFlight);
    }

    [Fact]
    public async Task Invoke_TimeoutThatFiresWhileTheExitedChildDrains_AnswersTheCleanExit()
    {
        var script = _rig.Script("tool", "printf done; sleep 3 &");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["timeoutMs"] = 300 }));
        _rig.Invoke("Tool");
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.Messages.OfType<ChildWaited>().Any()));
        Assert.Empty(_rig.Rig.Messages.OfType<ChildExited>());
        var key = Assert.Single(_rig.Starts).Key;
        Assert.Contains(_rig.Rig.Effects.OfType<CancelTimer>(), cancel => cancel.Key == DispatchReducer.TimeoutPrefix + key);

        _rig.Rig.Send(new TimerFired(DispatchReducer.TimeoutPrefix + key));
        _rig.Cli.Advance(TimeSpan.FromMilliseconds(300));
        var result = await _rig.ResultAsync();

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal("done", result.GetProperty("output").GetString());
        Assert.Empty(_rig.Kills);
    }

    [Fact]
    public async Task Invoke_ExitedChildWhoseDescendantHoldsTheOutput_PostsChildWaitedBeforeChildExitedAndAnswersOkWhenTheTimeoutPassesInTheGap()
    {
        var script = _rig.Script("tool", "printf done; sleep 3 &");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["timeoutMs"] = 300 }));
        _rig.Invoke("Tool");
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.Messages.OfType<ChildWaited>().Any()));
        var clock = System.Diagnostics.Stopwatch.StartNew();
        Assert.Empty(_rig.Rig.Messages.OfType<ChildExited>());

        _rig.Cli.Advance(TimeSpan.FromMilliseconds(400));
        var result = await _rig.ResultAsync();
        clock.Stop();

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal("done", result.GetProperty("output").GetString());
        Assert.False(result.TryGetProperty("error", out _));
        Assert.Empty(_rig.Kills);
        var order = _rig.Rig.Messages.Where(message => message is ChildWaited or ChildExited).ToList();
        Assert.IsType<ChildWaited>(order[0]);
        Assert.IsType<ChildExited>(order[1]);
        Assert.InRange(clock.Elapsed, TimeSpan.FromMilliseconds(DispatchLimits.KillGraceMs - 200), TimeSpan.FromMilliseconds(2500));
    }

    [Fact]
    public async Task Invoke_TimeoutAdvancedOnlyAfterChildExited_FiresNothingBecauseTheTimerIsAlreadyCanceled()
    {
        var script = _rig.Script("tool", "printf done; sleep 3 &");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["timeoutMs"] = 300 }));
        _rig.Invoke("Tool");
        var result = await _rig.ResultAsync();
        Assert.Single(_rig.Rig.Messages.OfType<ChildExited>());

        _rig.Cli.Advance(TimeSpan.FromMilliseconds(400));
        _rig.Pump();

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.DoesNotContain(_rig.Rig.Messages.OfType<TimerFired>(), fired => fired.Key.StartsWith(DispatchReducer.TimeoutPrefix, StringComparison.Ordinal));
        Assert.Empty(_rig.Kills);
        Assert.Single(_rig.Results());
    }

    [Fact]
    public async Task Invoke_NonzeroExit_AnswersTheStatusAndKeepsTheStdout()
    {
        var script = _rig.Script("tool", "echo partial; exit 3");
        _rig.Publish(DispatchRig.Entry("Tool", script));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("command exited with status 3", ErrorOf(result));
        Assert.Equal("partial\n", result.GetProperty("output").GetString());
    }

    [Fact]
    public async Task Invoke_NonzeroExitWithNoStdout_AnswersTheStatusWithoutAnOutputMember()
    {
        var script = _rig.Script("tool", "exit 4");
        _rig.Publish(DispatchRig.Entry("Tool", script));

        var result = await InvokeAsync("Tool");

        Assert.Equal("command exited with status 4", ErrorOf(result));
        Assert.False(result.TryGetProperty("output", out _));
    }

    [Fact]
    public async Task Invoke_CommandThatOutlivesItsTimeout_IsKilledWithTheFiveHundredMillisecondGraceAndAnswersTheTimeoutText()
    {
        var script = _rig.Script("tool", "echo before-kill; trap '' TERM; sleep 30");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["timeoutMs"] = 300 }));
        _rig.Invoke("Tool");
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.Messages.OfType<ChildOutput>().Any()));

        _rig.Cli.Advance(TimeSpan.FromMilliseconds(299));
        Assert.Empty(_rig.Kills);
        _rig.Cli.Advance(TimeSpan.FromMilliseconds(1));
        var result = await _rig.ResultAsync();

        var kill = Assert.Single(_rig.Kills);
        Assert.Equal(DispatchLimits.KillGraceMs, kill.GraceMs);
        Assert.Equal("command timed out after 300ms and was killed", ErrorOf(result));
        Assert.Contains("before-kill", result.GetProperty("output").GetString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Invoke_DetachedGrandchildThatHoldsTheOutputPipe_AnswersTheTimeoutWithinTheDrainBound()
    {
        Assert.SkipUnless(File.Exists("/usr/bin/setsid"), "needs the setsid program");
        var pidFile = _rig.DetachedPidFile;
        _rig.TrackDetached(pidFile);
        var script = _rig.Script("tool", $"setsid sh -c 'echo $$ > {pidFile}; exec sleep 30' >&1 2>&1 &\necho hello-before-timeout\nwhile true; do sleep 0.2; done");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["timeoutMs"] = 200 }));
        _rig.Invoke("Tool");
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.Messages.OfType<ChildOutput>().Any()));
        Assert.True(await _rig.UntilAsync(() => File.Exists(pidFile) && new FileInfo(pidFile).Length > 0));
        var grandchild = int.Parse(File.ReadAllText(pidFile).Trim(), System.Globalization.CultureInfo.InvariantCulture);
        var clock = System.Diagnostics.Stopwatch.StartNew();
        try
        {
            _rig.Cli.Advance(TimeSpan.FromMilliseconds(200));
            var result = await _rig.ResultAsync();

            Assert.True(clock.Elapsed < TimeSpan.FromSeconds(4), $"the answer took {clock.Elapsed}");
            Assert.Equal("command timed out after 200ms and was killed", ErrorOf(result));
            Assert.Contains("hello-before-timeout", result.GetProperty("output").GetString(), StringComparison.Ordinal);
        }
        finally
        {
            _rig.Dispose();
        }

        Assert.True(await Settled(() => !ProcessAlive.Is(grandchild)), $"the detached grandchild {grandchild} is still alive");
    }

    private static async Task<bool> Settled(Func<bool> condition)
    {
        var deadline = DateTime.UtcNow.AddSeconds(5);
        while (!condition() && DateTime.UtcNow < deadline)
            await Task.Delay(20);
        return condition();
    }

    [Fact]
    public async Task Invoke_CombinedStdoutAndStderrOverTheCap_IsCutAndEndsWithTheBunTruncationLine()
    {
        var script = _rig.Script("tool", "head -c 600 /dev/zero | tr '\\0' a; head -c 600 /dev/zero | tr '\\0' b >&2; trap '' TERM; sleep 30");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["maxOutputBytes"] = 1000 }));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("combined output truncated at 1000 bytes; command killed", ErrorOf(result));
        Assert.EndsWith("\n[...output truncated at 1000 bytes (combined stdout+stderr)]", result.GetProperty("output").GetString(), StringComparison.Ordinal);
        Assert.Equal(1, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE truncated = 1"));
    }

    [Fact]
    public async Task Invoke_TimeoutFiringInsideTheGraceAfterTheOutputCap_AnswersTheTimeoutTextAndStoresTruncatedFalseAsBunDoes()
    {
        var script = _rig.Script("tool", "head -c 600 /dev/zero | tr '\\0' a; trap '' TERM; sleep 30");
        _rig.Publish(DispatchRig.Entry("Tool", script, limits: new JsonObject { ["maxOutputBytes"] = 100, ["timeoutMs"] = 5000 }));
        _rig.Invoke("Tool");
        Assert.True(await _rig.UntilAsync(() => _rig.Kills.Count == 1));

        _rig.Cli.Advance(TimeSpan.FromMilliseconds(5000));
        var result = await _rig.ResultAsync();

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("command timed out after 5000ms and was killed", ErrorOf(result));
        Assert.DoesNotContain("output truncated", result.TryGetProperty("output", out var output) ? output.GetString()! : "", StringComparison.Ordinal);
        Assert.Equal(1, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE truncated = 0"));
        Assert.Equal(0, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE truncated = 1"));
    }

    [Fact]
    public async Task Invoke_Success_StoresOneEncryptedRowWithTheLabelAndKeepsPlaintextOutOfTheFiles()
    {
        var script = _rig.Script("tool", $"echo stdout-{Marker}; echo stderr-{Marker} >&2");
        _rig.Publish(DispatchRig.Entry("Tool", script, ["{msg}"], ["msg"]));

        await InvokeAsync("Tool", Params("msg", $"param-{Marker}"));

        Assert.Equal(1, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE label = 'Tool' AND truncated = 0"));
        Assert.Equal(12, _rig.RowCount("SELECT length(argv_iv) FROM command_invocations"));
        var needle = Encoding.UTF8.GetBytes(Marker);
        foreach (var path in new[] { _rig.Cli.Store.Home.DbPath, _rig.Cli.Store.Home.WalPath }.Where(File.Exists))
        {
            using var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite);
            using var memory = new MemoryStream();
            stream.CopyTo(memory);
            Assert.True(memory.ToArray().AsSpan().IndexOf(needle) < 0, $"{path} holds a plaintext value");
        }
    }

    [Fact]
    public async Task Invoke_RecordsOfTheInvocation_PrintNoArgvOrOutputText()
    {
        var script = _rig.Script("tool", $"echo stdout-{Marker}");
        _rig.Publish(DispatchRig.Entry("Tool", script, ["{msg}"], ["msg"]));
        await InvokeAsync("Tool", Params("msg", $"param-{Marker}"));

        var texts = _rig.Rig.Effects.Cast<object>().Concat(_rig.Rig.Messages).Where(item => item.GetType().Name.Contains("Invocation", StringComparison.Ordinal)).Select(item => item.ToString()!).ToList();

        Assert.NotEmpty(texts);
        Assert.All(texts, text => Assert.DoesNotContain(Marker, text, StringComparison.Ordinal));
    }
}
