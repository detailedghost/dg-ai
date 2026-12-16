using System.Text.Json;
using Dg.Daemon.Commands;

namespace Dg.Daemon.Tests.Commands.Job;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class SetupTests : IDisposable
{
    private const string Secret = "tok-alpha-91f3c2d8";
    private const string Instance = "instance-1";

    private readonly SourceRig _rig;
    private readonly string _work = Directory.CreateTempSubdirectory("dg-setup-").FullName;
    private readonly CaptureDaemon _daemon;
    private bool _granted;

    public SetupTests()
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows(), "needs POSIX modes");
        _rig = new SourceRig();
        _daemon = new CaptureDaemon(Reply);
        _rig.Lifecycle.WritePidFile(LifecycleRig.HandleOn(_daemon.Port, Environment.ProcessId, Instance));
        File.WriteAllText(Dg.Core.Daemon.OwnerToken.PathFor(_rig.Lifecycle.Paths), "owner-token");
        File.SetUnixFileMode(Dg.Core.Daemon.OwnerToken.PathFor(_rig.Lifecycle.Paths), UnixFileMode.UserRead | UnixFileMode.UserWrite);
        var folder = Directory.CreateDirectory(Path.Combine(_work, "tool")).FullName;
        File.WriteAllText(
            Path.Combine(folder, "package.json"),
            """{"dg":{"jobs":{"bot":{"argv":["./bin/run"],"continuous":true,"credentials":["token"]}},"credentials":{"token":{"prompt":"Token","required":true}}}}"""
        );
        Directory.CreateDirectory(Path.Combine(folder, "bin"));
        File.WriteAllText(Path.Combine(folder, "bin", "run"), "#!/bin/sh\nexit 0\n");
        File.SetUnixFileMode(Path.Combine(folder, "bin", "run"), (UnixFileMode)Convert.ToInt32("755", 8));
        Assert.Equal(0, _rig.RunAsync("job", "add", folder).GetAwaiter().GetResult());
        _rig.Lifecycle.Events.Clear();
    }

    public void Dispose()
    {
        _daemon.Dispose();
        _rig.Dispose();
        Directory.Delete(_work, recursive: true);
    }

    private (int Status, string Body) Reply(CapturedRequest request)
    {
        if (request.Path == "/healthz")
            return CaptureDaemon.Ok($$"""{"instanceId":"{{Instance}}"}""");
        if (request.Path == "/jobs")
            return CaptureDaemon.Ok("""{"jobs":[{"label":"bot","state":"running","pid":4321,"restarts":0,"lastExit":null,"logFile":"/l/bot.log","error":null}]}""");
        if (request.Body.Contains("\"ensure-grant\"", StringComparison.Ordinal))
        {
            _granted = true;
            return CaptureDaemon.Ok("""{"created":true,"path":"/g"}""");
        }
        if (request.Body.Contains("\"status\"", StringComparison.Ordinal))
            return CaptureDaemon.Ok($$"""{"prefix":"tool","grant":"{{(_granted ? "ok" : "missing")}}","credentials":[]}""");
        return CaptureDaemon.Ok("{}");
    }

    private string Answers(string json, string mode = "600")
    {
        var path = Path.Combine(_work, "answers.json");
        File.WriteAllText(path, json);
        File.SetUnixFileMode(path, (UnixFileMode)Convert.ToInt32(mode, 8));
        return path;
    }

    private static string ValueAnswer => "{\"version\":1,\"credentials\":{\"token\":{\"value\":\"" + Secret + "\"}}}";

    private string EverythingPrinted()
    {
        var logs = Directory.Exists(_rig.Lifecycle.Paths.LogDir) ? string.Concat(Directory.EnumerateFiles(_rig.Lifecycle.Paths.LogDir).Select(SharedFile.ReadAllText)) : "";
        return _rig.Stdout + _rig.Stderr + logs + _rig.ConfigText + _rig.SourcesText + string.Join('\n', _rig.Lifecycle.Events);
    }

    [Fact]
    public async Task JobEnable_SetupFileWithAValue_StoresItThroughTheDaemonEnablesTheJobAndMarksSetupDone()
    {
        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", Answers(ValueAnswer));

        Assert.Equal(0, exit);
        Assert.Equal(
            [
                """{"operation":"status"}""",
                $$$"""{"operation":"set","name":"tool/token","value":"{{{Secret}}}","meta":{"createdBy":"dg job setup"}}""",
                """{"operation":"ensure-grant"}""",
            ],
            _daemon.Credentials.Select(request => request.Body)
        );
        Assert.Contains("stored token\n", _rig.Stdout);
        Assert.True(JsonDocument.Parse(_rig.ConfigText).RootElement.GetProperty("jobs").GetProperty("bot").GetProperty("enabled").GetBoolean());
        Assert.Equal("bot", JsonDocument.Parse(_rig.SourcesText).RootElement.GetProperty("tool").GetProperty("setupDone")[0].GetString());
    }

    [Fact]
    public async Task JobEnable_SetupFileWithAValue_ShowsTheValueNowhereButTheRequestBody()
    {
        await _rig.RunAsync("job", "enable", "bot", "--setup", Answers(ValueAnswer));

        Assert.DoesNotContain(Secret, EverythingPrinted());
    }

    [Fact]
    public async Task JobEnable_SetupFileWithAValue_PutsNoValueInAChildArgvOrEnvironment()
    {
        var processes = new PhaseProcesses(_rig.Processes, _rig.Registry);
        _rig.Processes = processes;

        await _rig.RunAsync("job", "enable", "bot", "--setup", Answers(ValueAnswer));

        Assert.All(processes.Git.Concat(processes.Builds), start =>
        {
            Assert.DoesNotContain(Secret, string.Join(' ', start.Arguments));
            Assert.DoesNotContain(start.Environment?.Values ?? [], value => value?.Contains(Secret, StringComparison.Ordinal) == true);
        });
    }

    [Fact]
    public async Task JobEnable_SetupFileThatLacksARequiredAnswerWithNoTerminal_GivesTheBunText()
    {
        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", Answers("""{"version":1,"credentials":{}}"""));

        Assert.Equal(1, exit);
        Assert.Contains("job enable: credentials missing or expired: token — run dg job setup bot in a terminal, or give --setup", _rig.Stderr);
        Assert.DoesNotContain(_daemon.Credentials, request => request.Body.Contains("\"set\"", StringComparison.Ordinal));
    }

    [Fact]
    public async Task JobEnable_SetupFileThatIsReadableByOthers_IsRefusedWithTheBunText()
    {
        var path = Answers(ValueAnswer, "644");

        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", path);

        Assert.Equal(1, exit);
        Assert.Contains($"--setup file {path} is readable by other users; run chmod 600 on it", _rig.Stderr);
        Assert.DoesNotContain(Secret, _rig.Stderr);
    }

    [Fact]
    public async Task JobEnable_SetupFileThatIsAFifo_IsRefusedWithoutBlocking()
    {
        var path = Path.Combine(_work, "fifo");
        using (var make = System.Diagnostics.Process.Start("mkfifo", path)!)
        {
            make.WaitForExit();
            Assert.SkipUnless(make.ExitCode == 0, "needs mkfifo");
        }

        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", path).WaitAsync(TimeSpan.FromSeconds(20), TestContext.Current.CancellationToken);

        Assert.Equal(1, exit);
        Assert.Contains($"--setup file is not a regular file: {path}", _rig.Stderr);
    }

    [Fact]
    public async Task JobEnable_SetupFileThatDoesNotExist_RefusesWithTheCannotReadText()
    {
        var path = Path.Combine(_work, "nope.json");

        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", path);

        Assert.Equal(1, exit);
        Assert.Contains($"--setup: cannot read {path}", _rig.Stderr);
    }

    [Fact]
    public async Task JobEnable_SetupFileOver128KiB_RefusesWithTheSizeText()
    {
        var path = Answers(ValueAnswer + new string(' ', 128 * 1024));

        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", path);

        Assert.Equal(1, exit);
        Assert.Contains("--setup input is larger than 128 KiB", _rig.Stderr);
    }

    [Fact]
    public async Task JobEnable_SetupFromStdinWithNoFinalLineFeed_ReadsTheWholeInput()
    {
        _rig.Prompter.Stdin = ValueAnswer;

        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", "-");

        Assert.Equal(0, exit);
        Assert.Contains("stored token\n", _rig.Stdout);
    }

    [Fact]
    public async Task JobEnable_SetupFromStdinWithSeveralAnswersAndAFinalLineFeed_ReadsEveryAnswer()
    {
        _rig.Prompter.Stdin = "{\"version\":1,\"credentials\":{\"token\":{\"value\":\"" + Secret + "\",\"meta\":{\"account\":\"me\"}}}}\n";

        var exit = await _rig.RunAsync("job", "enable", "bot", "--setup", "-");

        Assert.Equal(0, exit);
        Assert.Contains("\"meta\":{\"account\":\"me\",\"createdBy\":\"dg job setup\"}", _daemon.Credentials.Single(request => request.Body.Contains("\"set\"", StringComparison.Ordinal)).Body);
    }

    [Fact]
    public async Task JobEnable_OnATerminalWithNoSetupFile_AsksForTheValueHiddenAndStoresIt()
    {
        _rig.Prompter.Terminal = true;
        _rig.Prompter.Enqueue(Secret);

        var exit = await _rig.RunAsync("job", "enable", "bot");

        Assert.Equal(0, exit);
        Assert.Equal(["Token: "], _rig.Prompter.Hidden);
        Assert.DoesNotContain(Secret, EverythingPrinted());
        Assert.Contains($"\"value\":\"{Secret}\"", _daemon.Credentials.Single(request => request.Body.Contains("\"set\"", StringComparison.Ordinal)).Body);
    }

    [Fact]
    public async Task JobEnable_RequiredValueTypedEmptyOnATerminal_AsksAgainAndNamesTheCredential()
    {
        _rig.Prompter.Terminal = true;
        _rig.Prompter.Enqueue("", Secret);

        var exit = await _rig.RunAsync("job", "enable", "bot");

        Assert.Equal(0, exit);
        Assert.Equal(["Token: ", "Token: "], _rig.Prompter.Hidden);
        Assert.Contains("token is required\n", _rig.Stderr);
    }

    [Fact]
    public async Task JobSetup_WithNoTerminal_RefusesWithTheBunText()
    {
        var exit = await _rig.RunAsync("job", "setup", "bot");

        Assert.Equal(1, exit);
        Assert.Contains("job setup: this command asks questions — run it in a terminal, or use dg job enable --setup <file>", _rig.Stderr);
    }

    [Fact]
    public async Task JobSetup_HostStdinAndStderrNotTerminalsWhilePrompterIsTerminal_RefusesWithTheBunText()
    {
        _rig.HostTerminal = false;
        _rig.Prompter.Terminal = true;
        _rig.Prompter.Enqueue(Secret);

        var exit = await _rig.RunAsync("job", "setup", "bot");

        Assert.Equal(1, exit);
        Assert.Contains("job setup: this command asks questions — run it in a terminal, or use dg job enable --setup <file>", _rig.Stderr);
        Assert.Empty(_rig.Prompter.Hidden);
    }

    [Fact]
    public async Task JobSetup_HostTerminalWhilePrompterIsNotTerminal_AsksForTheValue()
    {
        _rig.HostTerminal = true;
        _rig.Prompter.Terminal = false;
        _rig.Prompter.Enqueue(Secret);

        var exit = await _rig.RunAsync("job", "setup", "bot");

        Assert.Equal(0, exit);
        Assert.Equal(["Token: "], _rig.Prompter.Hidden);
        Assert.DoesNotContain("this command asks questions", _rig.Stderr);
    }

    [Fact]
    public async Task JobSetup_RefreshWithRotateToken_RefusesWithTheBunText()
    {
        var exit = await _rig.RunAsync("job", "setup", "bot", "--refresh", "--rotate-token");

        Assert.Equal(1, exit);
        Assert.Contains("job setup: give --refresh alone", _rig.Stderr);
    }

    [Fact]
    public async Task JobSetup_RotateTokenWhenTheGrantIsMissing_RefusesWithTheBunText()
    {
        var exit = await _rig.RunAsync("job", "setup", "bot", "--rotate-token");

        Assert.Equal(1, exit);
        Assert.Contains("job setup: job \"bot\" has no token to rotate — run dg job enable bot", _rig.Stderr);
    }

    [Fact]
    public async Task JobSetup_RotateTokenAfterEnable_PostsRotateGrantAndPrintsTheRotatedLine()
    {
        Assert.Equal(0, await _rig.RunAsync("job", "enable", "bot", "--setup", Answers(ValueAnswer)));
        _rig.Lifecycle.Events.Clear();

        var exit = await _rig.RunAsync("job", "setup", "bot", "--rotate-token");

        Assert.Equal(0, exit);
        Assert.Contains("""{"operation":"rotate-grant"}""", _daemon.Credentials.Select(request => request.Body));
        Assert.Contains("rotated the token of the prefix tool/\n", _rig.Stdout);
    }

    [Fact]
    public async Task JobSetup_RefreshOfAJobWhoseCredentialsHaveNoSource_RefusesWithTheBunText()
    {
        Assert.Equal(0, await _rig.RunAsync("job", "enable", "bot", "--setup", Answers(ValueAnswer)));

        var exit = await _rig.RunAsync("job", "setup", "bot", "--refresh");

        Assert.Equal(1, exit);
        Assert.Contains("job setup: no credential of job \"bot\" has a source — run dg job setup bot to enter a value", _rig.Stderr);
    }
}
