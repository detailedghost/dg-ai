using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Dispatch;

namespace Dg.Daemon.Tests.Dispatch;

public sealed class DispatchChildHelperTests : IDisposable
{
    private static readonly Lock EnvironmentGate = new();
    private readonly DispatchRig _rig = new();

    public void Dispose() => _rig.Dispose();

    private static string ErrorOf(JsonElement result) => result.GetProperty("error").GetString()!;

    private async Task<JsonElement> InvokeAsync(string label, JsonObject? parameters = null, int index = 0)
    {
        _rig.Invoke(label, parameters);
        return await _rig.ResultAsync(index);
    }

    [Fact]
    public async Task Invoke_HelperChild_AnswersItsStdoutAfterOneInsertedSeparator()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.EchoArgs, ["{msg}"], ["msg"]));

        var result = await InvokeAsync("Tool", new JsonObject { ["msg"] = "hello" });

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal("--|hello", result.GetProperty("output").GetString());
        var start = Assert.Single(_rig.Starts).Start;
        Assert.Equal(DispatchChildMode.SelfCommand().Program, start.Program);
        Assert.Equal([.. DispatchChildMode.Arguments(DispatchChildMode.EchoArgs), "--", "hello"], start.Arguments);
        Assert.Equal(_rig.Cwd, start.Cwd);
    }

    [Fact]
    public async Task Invoke_HelperChildThatExitsNonzero_AnswersTheStatusWithoutAnOutputMember()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.ExitCode));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal($"command exited with status {DispatchChildMode.ExitStatus}", ErrorOf(result));
        Assert.False(result.TryGetProperty("output", out _));
    }

    [Fact]
    public async Task Invoke_HelperChildThatOutlivesItsTimeout_IsKilledWithTheGraceAndAnswersTheTimeoutText()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.SleepIgnoreTerm, limits: new JsonObject { ["timeoutMs"] = 300 }));
        _rig.Invoke("Tool");
        Assert.True(await _rig.UntilAsync(() => _rig.Rig.Messages.OfType<ChildOutput>().Any()));

        _rig.Cli.Advance(TimeSpan.FromMilliseconds(299));
        Assert.Empty(_rig.Kills);
        _rig.Cli.Advance(TimeSpan.FromMilliseconds(1));
        var result = await _rig.ResultAsync();

        var kill = Assert.Single(_rig.Kills);
        Assert.Equal(DispatchLimits.KillGraceMs, kill.GraceMs);
        Assert.Equal("command timed out after 300ms and was killed", ErrorOf(result));
        Assert.Contains(DispatchChildMode.BeforeKill, result.GetProperty("output").GetString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Invoke_HelperChildFloodingPastTheCap_IsCutAndEndsWithTheTruncationLine()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.Flood, ["600"], limits: new JsonObject { ["maxOutputBytes"] = 1000 }));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("combined output truncated at 1000 bytes; command killed", ErrorOf(result));
        Assert.EndsWith("\n[...output truncated at 1000 bytes (combined stdout+stderr)]", result.GetProperty("output").GetString(), StringComparison.Ordinal);
        Assert.Equal(1, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE truncated = 1"));
    }

    [Fact]
    public async Task Invoke_InvalidUtf8UnderTheCapInRawBytes_IsNotCutAlthoughItsDecodedTextIsLonger()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.RawFf, ["600"], limits: new JsonObject { ["maxOutputBytes"] = 1000 }));

        var result = await InvokeAsync("Tool");

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal(new string('\uFFFD', 600), result.GetProperty("output").GetString());
        Assert.Equal(600, _rig.Rig.Messages.OfType<ChildOutput>().Sum(output => output.RawLength));
        Assert.Empty(_rig.Kills);
    }

    [Fact]
    public async Task Invoke_InvalidUtf8OverTheCapInRawBytes_IsCutAndEndsWithTheTruncationLine()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.RawFf, ["1001"], limits: new JsonObject { ["maxOutputBytes"] = 1000 }));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("combined output truncated at 1000 bytes; command killed", ErrorOf(result));
    }

    [Fact]
    public async Task Invoke_InvalidUtf8UnderTheDefaultCapInRawBytes_AnswersOkNotTruncated()
    {
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.RawFf, ["100000"]));

        var result = await InvokeAsync("Tool");

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.False(result.TryGetProperty("error", out _));
        Assert.Equal(new string('\uFFFD', 100_000), result.GetProperty("output").GetString());
        Assert.Equal(100_000, _rig.Rig.Messages.OfType<ChildOutput>().Sum(output => output.RawLength));
        Assert.Equal(1, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE truncated = 0"));
        Assert.Empty(_rig.Kills);
    }

    [Fact]
    public async Task Invoke_InvalidUtf8OneByteOverTheDefaultCapInRawBytes_AnswersTheTruncationTextAndStoresTruncated()
    {
        var cap = DispatchLimits.MaxOutputBytes;
        _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.RawFf, [(cap + 1).ToString(System.Globalization.CultureInfo.InvariantCulture)]));

        var result = await InvokeAsync("Tool");

        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal($"combined output truncated at {cap} bytes; command killed", ErrorOf(result));
        Assert.EndsWith($"\n[...output truncated at {cap} bytes (combined stdout+stderr)]", result.GetProperty("output").GetString(), StringComparison.Ordinal);
        Assert.Equal(1, _rig.RowCount("SELECT COUNT(*) FROM command_invocations WHERE truncated = 1"));
    }

    [Fact]
    public async Task Invoke_HostVariableThatIsUnset_IsAbsentFromTheChildEnvironment()
    {
        const string Name = "LANG";
        string? saved;
        lock (EnvironmentGate)
        {
            saved = Environment.GetEnvironmentVariable(Name);
            try
            {
                Environment.SetEnvironmentVariable(Name, null);
                _rig.Publish(DispatchRig.SelfEntry("Tool", DispatchChildMode.EnvProbe, [Name]));
                _rig.Invoke("Tool");
                _rig.Pump();
            }
            finally
            {
                Environment.SetEnvironmentVariable(Name, saved);
            }
        }

        var result = await _rig.ResultAsync();

        Assert.True(result.GetProperty("ok").GetBoolean());
        Assert.Equal(DispatchChildMode.Absent, result.GetProperty("output").GetString());
        var environment = Assert.Single(_rig.Starts).Start.Environment!;
        Assert.False(environment.ContainsKey(Name));
    }

    [Fact]
    public async Task Invoke_ProgramThatResolvesOnlyOnTheLookupPath_AnswersExecutableNotFoundThroughChildStartFailed()
    {
        var name = OperatingSystem.IsWindows() ? "dg-ghost.exe" : "dg-ghost";
        var ghost = Path.Combine(_rig.Bin, name);
        File.WriteAllText(ghost, "not a program");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(ghost, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        _rig.Publish(DispatchRig.Entry("Tool", Path.GetFileNameWithoutExtension(name)));

        var result = await InvokeAsync("Tool");

        var failed = Assert.Single(_rig.Rig.Messages.OfType<ChildStartFailed>());
        Assert.Equal("ENOENT", failed.Code);
        Assert.False(result.GetProperty("ok").GetBoolean());
        Assert.Equal("executable not found (ENOENT): dg-ghost", ErrorOf(result));
        Assert.Equal(0, _rig.Rig.State.Dispatch.DaemonInFlight);
    }

    [Fact]
    public async Task Invoke_AtThePerSessionLimit_RefusesTheNextAndAdmitsAgainAfterTheGateReleasesTheHelpers()
    {
        var gate = Path.Combine(_rig.Root, "gate");
        _rig.Publish(DispatchRig.SelfEntry("Slow", DispatchChildMode.WaitGate, [gate]));
        _rig.Invoke("Slow");
        _rig.Invoke("Slow");
        Assert.True(await _rig.UntilAsync(() => _rig.Starts.Count == 2));

        _rig.Invoke("Slow");
        var refused = await _rig.ResultAsync();

        Assert.False(refused.GetProperty("ok").GetBoolean());
        Assert.Equal("too many concurrent invocations for this session (max 2)", ErrorOf(refused));
        Assert.Equal(2, _rig.Starts.Count);
        File.WriteAllText(gate, "");
        Assert.True(await _rig.UntilAsync(() => _rig.Results().Count == 3, seconds: 20));
        _rig.Invoke("Slow");
        var admitted = await _rig.ResultAsync(3);
        Assert.True(admitted.GetProperty("ok").GetBoolean());
        Assert.Equal(0, _rig.Rig.State.Dispatch.DaemonInFlight);
    }
}
