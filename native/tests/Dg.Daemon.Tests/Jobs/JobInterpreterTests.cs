using System.Collections.Concurrent;
using System.Globalization;
using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class JobInterpreterTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);
    private readonly StoreHome _home = new();
    private readonly string _cwd = Directory.CreateTempSubdirectory("dg-job-cwd-").FullName;
    private readonly string _bin = Directory.CreateTempSubdirectory("dg-job-bin-").FullName;
    private readonly Poster _poster = new();
    private readonly List<JobInterpreter> _interpreters = [];

    public void Dispose()
    {
        foreach (var interpreter in _interpreters)
            interpreter.Dispose();
        _home.Dispose();
        Directory.Delete(_cwd, recursive: true);
        Directory.Delete(_bin, recursive: true);
    }

    private sealed class Poster : IMessagePoster
    {
        private readonly ConcurrentQueue<IDaemonMessage> _messages = new();

        public IReadOnlyList<IDaemonMessage> All => [.. _messages];

        public void Post(IDaemonMessage message) => _messages.Enqueue(message);
    }

    private JobInterpreter Open(string entryJson, Func<string, string?>? credential = null, Dictionary<string, string?>? daemonEnv = null)
    {
        var config = JsJson.Parse(Encoding.UTF8.GetBytes("{\"jobs\":{\"job\":" + entryJson.Replace("$CWD", _cwd.Replace("\\", "\\\\", StringComparison.Ordinal), StringComparison.Ordinal) + "}}"));
        var interpreter = new JobInterpreter(
            new JobInterpreterSeams
            {
                Paths = _home.Paths,
                Environment = daemonEnv ?? new Dictionary<string, string?> { ["PATH"] = $"{_bin}:/usr/bin:/bin", ["HOME"] = _home.Root },
                LoadConfig = () => config,
                DaemonUrl = () => "http://127.0.0.1:4100",
                ReadCredential = credential ?? (_ => null),
            }
        );
        _interpreters.Add(interpreter);
        return interpreter;
    }

    private async Task<JobRunFinished> FinishedAsync(long runId)
    {
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            if (_poster.All.OfType<JobRunFinished>().FirstOrDefault(done => done.RunId == runId) is { } found)
                return found;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException($"run {runId} never finished");
    }

    private string LogText() => File.Exists(LogPath) ? File.ReadAllText(LogPath) : "";

    private string LogPath => Path.Combine(_home.Paths.LogDir, "service-job.log");

    private string Tool(string name, string body)
    {
        var path = Path.Combine(name.StartsWith('/') ? "" : _bin, name);
        File.WriteAllText(path, body);
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    [Fact]
    public async Task Run_FeedJob_CollectsStdoutAndTheChildEnvironmentHoldsNoDaemonVariable()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var daemon = new Dictionary<string, string?> { ["PATH"] = $"{_bin}:/usr/bin:/bin", ["DG_DAEMON_NATIVE"] = "1", ["AWS_SECRET_ACCESS_KEY"] = "leak" };
        var interpreter = Open("""{"every":"1h","argv":["/usr/bin/env"],"cwd":"$CWD","enabled":true,"feed":true}""", daemonEnv: daemon);

        interpreter.Run(new StartJobChild("job:1", "job", 1), _poster);
        var done = await FinishedAsync(1);

        Assert.Equal(0, done.ExitCode);
        Assert.Contains("DG_SERVICE_LABEL=job\n", done.Stdout, StringComparison.Ordinal);
        Assert.DoesNotContain("DG_DAEMON_NATIVE", done.Stdout, StringComparison.Ordinal);
        Assert.DoesNotContain("AWS_SECRET_ACCESS_KEY", done.Stdout, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_ProgramNameWithAPlantedFileInTheJobCwd_RunsThePathProgram()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Tool("report", "#!/bin/sh\nprintf from-path\n");
        var planted = Path.Combine(_cwd, "report");
        File.WriteAllText(planted, "#!/bin/sh\nprintf from-cwd\n");
        File.SetUnixFileMode(planted, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var interpreter = Open("""{"every":"1h","argv":["report"],"cwd":"$CWD","enabled":true,"feed":true}""");

        interpreter.Run(new StartJobChild("job:2", "job", 2), _poster);

        Assert.Equal("from-path", (await FinishedAsync(2)).Stdout);
    }

    [Fact]
    public async Task Run_FeedJobPastTheOutputCap_IsKilledAndReportsTruncated()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","yes aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa"],"cwd":"$CWD","enabled":true,"feed":true}""");

        interpreter.Run(new StartJobChild("job:3", "job", 3), _poster);
        var done = await FinishedAsync(3);

        Assert.True(done.OutputTruncated);
        Assert.True(done.Stdout.Length <= DispatchLimits.MaxOutputBytes + 65_536);
    }

    [Fact]
    public async Task Run_KillChild_EndsTheWholeProcessGroupWithNoSurvivorAfterTheGrace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","sleep 300 & echo $! > $CWD/grandchild.pid; wait"],"cwd":"$CWD","enabled":true,"feed":true,"timeoutMs":600000}""");
        interpreter.Run(new StartJobChild("job:4", "job", 4), _poster);
        var grandchild = await GrandchildPidAsync();

        interpreter.Run(new KillChild("job:4", DispatchLimits.KillGraceMs), _poster);
        var done = await FinishedAsync(4);
        await Task.Delay(TimeSpan.FromMilliseconds(DispatchLimits.KillGraceMs + 500), TestContext.Current.CancellationToken);

        Assert.NotEqual(0, done.ExitCode);
        Assert.False(ProcessAlive.Is(grandchild));
    }

    private string PidFile => Path.Combine(_cwd, "grandchild.pid");

    private async Task<int> GrandchildPidAsync()
    {
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            if (File.Exists(PidFile) && int.TryParse(File.ReadAllText(PidFile).Trim(), CultureInfo.InvariantCulture, out var pid))
                return pid;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException("no grandchild pid");
    }

    [Fact]
    public async Task Run_PlainJobLog_NeverPassesMaxLogBytes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","head -c 7000000 /dev/zero | tr '\\0' 'x'"],"cwd":"$CWD","enabled":true}""");

        interpreter.Run(new StartJobChild("job:5", "job", 5), _poster);
        await FinishedAsync(5);

        Assert.True(new FileInfo(LogPath).Length <= Supervisor.MaxLogBytes);
    }

    [Fact]
    public async Task Run_CredentialBoundValueInChildOutput_NeverReachesTheLogOrTheMessage()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const string Value = "fixture-credential-value-5d2e91";
        var interpreter = Open(
            """{"every":"1h","argv":["/bin/sh","-c","printf %s \"$API_KEY\"; printf %s \"$API_KEY\" >&2"],"cwd":"$CWD","enabled":true,"feed":true,"grant":"github.com","credentials":["api-key"],"credentialEnv":{"API_KEY":"api-key"}}""",
            credential: name => name == "github.com/api-key" ? Value : null
        );

        interpreter.Run(new StartJobChild("job:6", "job", 6), _poster);
        var done = await FinishedAsync(6);

        Assert.DoesNotContain(Value, LogText(), StringComparison.Ordinal);
        Assert.DoesNotContain(Value, done.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_GrantTokenFile_HoldsTheTokenForTheChildButTheTokenIsInNoEnvironmentVariableArgvOrLog()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const string Token = "grant-token-fixture-77a1c3";
        Directory.CreateDirectory(_home.Paths.GrantsDir);
        File.WriteAllText(Path.Combine(_home.Paths.GrantsDir, "github.com.token"), Token);
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","env; echo \"$0 $*\""],"cwd":"$CWD","enabled":true,"feed":true,"grant":"github.com"}""");

        interpreter.Run(new StartJobChild("job:7", "job", 7), _poster);
        var done = await FinishedAsync(7);

        Assert.Contains($"DG_CREDENTIAL_GRANT_FILE={Path.Combine(_home.Paths.GrantsDir, "github.com.token")}\n", done.Stdout, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, done.Stdout, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, LogText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_ChildPrintsItsGrantToken_TheTokenNeverReachesTheLog()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const string Token = "grant-token-fixture-3b9e04";
        Directory.CreateDirectory(_home.Paths.GrantsDir);
        File.WriteAllText(Path.Combine(_home.Paths.GrantsDir, "github.com.token"), Token);
        var interpreter = Open(
            """{"every":"1h","argv":["/bin/sh","-c","cat \"$DG_CREDENTIAL_GRANT_FILE\"; echo; cat \"$DG_CREDENTIAL_GRANT_FILE\" >&2"],"cwd":"$CWD","enabled":true,"grant":"github.com"}"""
        );

        interpreter.Run(new StartJobChild("job:9", "job", 9), _poster);
        var done = await FinishedAsync(9);

        Assert.Equal(0, done.ExitCode);
        var log = LogText();
        Assert.NotEmpty(log);
        Assert.DoesNotContain(Token, log, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_EnvFileThatIsAFifo_IsRefusedAsAFailedRunAndDoesNotBlock()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "named pipes made by mkfifo");
        var fifo = Path.Combine(_cwd, "pipe.env");
        using (var make = System.Diagnostics.Process.Start(new System.Diagnostics.ProcessStartInfo("mkfifo", [fifo]) { UseShellExecute = false })!)
            await make.WaitForExitAsync(TestContext.Current.CancellationToken);
        var interpreter = Open("{\"every\":\"1h\",\"argv\":[\"/usr/bin/env\"],\"cwd\":\"$CWD\",\"enabled\":true,\"feed\":true,\"envFile\":\"" + fifo + "\"}");

        interpreter.Run(new StartJobChild("job:8", "job", 8), _poster);
        var done = await FinishedAsync(8);

        Assert.NotEqual(0, done.ExitCode);
        Assert.Contains("is not a regular file", done.FailureReason ?? "", StringComparison.Ordinal);
    }

    private const string PinnedSha = "0123456789012345678901234567890123456789";

    private string GatedGit()
    {
        var gate = Path.Combine(_cwd, "git.gate");
        Tool(
            "git",
            $"#!/bin/sh\nwhile [ ! -e '{gate}' ]; do /bin/sleep 0.05; done\ncase \"$*\" in *rev-parse*) echo {PinnedSha}; echo abcdef;; esac\n"
        );
        Directory.CreateDirectory(Path.Combine(_home.Paths.JobsDir, "demo"));
        File.WriteAllText(
            _home.Paths.JobSourcesPath,
            "{\"demo\":{\"kind\":\"git\",\"url\":\"https://example.org/d.git\",\"ref\":null,\"sha\":\"" + PinnedSha
            + "\",\"jobs\":[\"job\"],\"declarationHash\":\"h\",\"credentials\":{},\"pin\":{\"kind\":\"commit\",\"value\":\"" + PinnedSha + "\"}}}"
        );
        return gate;
    }

    private async Task<T> PostedAsync<T>(Func<T, bool> match)
        where T : IDaemonMessage
    {
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            if (_poster.All.OfType<T>().FirstOrDefault(match) is { } found)
                return found;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException($"no {typeof(T).Name} was posted");
    }

    [Fact]
    public async Task Run_StartWhoseGitPinCheckIsSlow_ReturnsAtOnceAndPostsTheStartedChildAfterwards()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var gate = GatedGit();
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","exec /bin/sleep 300"],"cwd":"$CWD","enabled":true,"timeoutMs":600000}""");
        int pid;
        try
        {
            var returned = await Task.Run(() => interpreter.Run(new StartJobChild("job:10", "job", 10), _poster), TestContext.Current.CancellationToken)
                .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);

            Assert.Null(returned);
            Assert.Empty(_poster.All.OfType<JobChildStarted>());
            Assert.False(interpreter.TryPidOf("job:10", out _));
        }
        finally
        {
            File.WriteAllText(gate, "");
        }
        var started = await PostedAsync<JobChildStarted>(message => message.Key == "job:10");
        pid = started.Pid;

        Assert.True(interpreter.TryPidOf("job:10", out var known));
        Assert.Equal(pid, known);
        interpreter.Run(new KillChild("job:10", 0), _poster);
        await FinishedAsync(10);
    }

    [Fact]
    public async Task Run_KillChildWhileThePinCheckIsPending_KillsTheChildRightAfterItStartsAndReportsTheExit()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var gate = GatedGit();
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","exec /bin/sleep 300"],"cwd":"$CWD","enabled":true,"timeoutMs":600000}""");
        try
        {
            await Task.Run(() => interpreter.Run(new StartJobChild("job:11", "job", 11), _poster), TestContext.Current.CancellationToken)
                .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            interpreter.Run(new KillChild("job:11", 0), _poster);
        }
        finally
        {
            File.WriteAllText(gate, "");
        }

        var started = await PostedAsync<JobChildStarted>(message => message.Key == "job:11");
        var done = await FinishedAsync(11);

        Assert.True(done.TimedOut);
        Assert.False(ProcessAlive.Is(started.Pid));
    }

    [Fact]
    public async Task Dispose_WhileThePinCheckIsPending_LeavesNoChildBehind()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var gate = GatedGit();
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","exec /bin/sleep 300"],"cwd":"$CWD","enabled":true,"timeoutMs":600000}""");
        try
        {
            await Task.Run(() => interpreter.Run(new StartJobChild("job:12", "job", 12), _poster), TestContext.Current.CancellationToken)
                .WaitAsync(TimeSpan.FromSeconds(10), TestContext.Current.CancellationToken);
            interpreter.Dispose();
        }
        finally
        {
            File.WriteAllText(gate, "");
        }

        await FinishedAsync(12);
        if (_poster.All.OfType<JobChildStarted>().FirstOrDefault(message => message.Key == "job:12") is { } started)
            Assert.False(ProcessAlive.Is(started.Pid));
    }

    [Fact]
    public async Task Run_CredentialBoundStart_ReadsCredentialsOnTheCallingThreadOnly()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var readers = new ConcurrentBag<int>();
        var interpreter = Open(
            """{"every":"1h","argv":["/bin/sh","-c","exit 0"],"cwd":"$CWD","enabled":true,"grant":"github.com","credentials":["api-key"],"credentialEnv":{"API_KEY":"api-key"}}""",
            credential: _ =>
            {
                readers.Add(Environment.CurrentManagedThreadId);
                return "bound-value-4c7e";
            }
        );
        var caller = Environment.CurrentManagedThreadId;

        interpreter.Run(new StartJobChild("job:13", "job", 13), _poster);
        await FinishedAsync(13);

        Assert.NotEmpty(readers);
        Assert.All(readers, reader => Assert.Equal(caller, reader));
    }
}
