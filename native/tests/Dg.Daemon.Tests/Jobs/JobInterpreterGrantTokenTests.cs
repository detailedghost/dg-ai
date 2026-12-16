using System.Collections.Concurrent;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Json;
using Dg.Core.Redact;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class JobInterpreterGrantTokenTests : IDisposable
{
    private const string Prefix = "github.com";
    private const string Token = "grant-token-fixture-9c41d8e7b2a6";
    private const string PrintsToken = "cat \"$DG_CREDENTIAL_GRANT_FILE\"; echo; cat \"$DG_CREDENTIAL_GRANT_FILE\" >&2; echo >&2";
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);

    private readonly StoreHome _home = new();
    private readonly string _cwd = Directory.CreateTempSubdirectory("dg-grant-cwd-").FullName;
    private readonly Poster _poster = new();
    private readonly List<JobInterpreter> _interpreters = [];

    public void Dispose()
    {
        foreach (var interpreter in _interpreters)
            interpreter.Dispose();
        _home.Dispose();
        Directory.Delete(_cwd, recursive: true);
    }

    private sealed class Poster : IMessagePoster
    {
        private readonly ConcurrentQueue<IDaemonMessage> _messages = new();

        public IReadOnlyList<IDaemonMessage> All => [.. _messages];

        public void Post(IDaemonMessage message) => _messages.Enqueue(message);
    }

    private static string Quote(string text) => "\"" + text.Replace("\\", "\\\\", StringComparison.Ordinal).Replace("\"", "\\\"", StringComparison.Ordinal) + "\"";

    private string Entry(string mode, string body, string extra = "") =>
        "{" + mode + ",\"argv\":[\"/bin/sh\",\"-c\"," + Quote(body) + "],\"cwd\":" + Quote(_cwd) + ",\"enabled\":true,\"grant\":\"" + Prefix + "\"" + extra + "}";

    private JobInterpreter Open(string entryJson, Func<string, string?>? credential = null)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var config = JsJson.Parse(Encoding.UTF8.GetBytes("{\"jobs\":{\"job\":" + entryJson + "}}"));
        var interpreter = new JobInterpreter(
            new JobInterpreterSeams
            {
                Paths = _home.Paths,
                Environment = new Dictionary<string, string?> { ["PATH"] = "/usr/bin:/bin", ["HOME"] = _home.Root },
                LoadConfig = () => config,
                DaemonUrl = () => "http://127.0.0.1:4100",
                ReadCredential = credential ?? (_ => null),
            }
        );
        _interpreters.Add(interpreter);
        return interpreter;
    }

    private string WriteToken() => GrantTokenFile.Write(_home.Paths.GrantsDir, Prefix, new Secret(Token));

    private string LogText() => File.ReadAllText(Path.Combine(_home.Paths.LogDir, "service-job.log"));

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

    private static async Task<T> RigPostedAsync<T>(ReducerHarness rig)
        where T : IDaemonMessage
    {
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            if (rig.Posted.OfType<T>().SingleOrDefault() is { } found)
                return found;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException($"no {typeof(T).Name} was posted");
    }

    private static void AssertTokenRedactedInLog(string log)
    {
        Assert.DoesNotContain(Token, log, StringComparison.Ordinal);
        Assert.Contains(Redaction.Redacted, log, StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("cat \"$DG_CREDENTIAL_GRANT_FILE\"")]
    [InlineData("cat \"$DG_CREDENTIAL_GRANT_FILE\" >&2")]
    [InlineData(PrintsToken)]
    public async Task Run_ScheduledJobThatPrintsItsGrantTokenFile_LogHoldsTheRedactionMarkerAndNoTokenText(string body)
    {
        var token = WriteToken();
        Assert.Equal(Token, File.ReadAllText(token));
        var interpreter = Open(Entry("\"every\":\"1h\"", body));

        interpreter.Run(new StartJobChild("job:run:job:1", "job", 1), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 1);

        Assert.Equal(0, done.ExitCode);
        Assert.Null(done.FailureReason);
        AssertTokenRedactedInLog(LogText());
        Assert.DoesNotContain(Token, done.ToString(), StringComparison.Ordinal);
    }

    [Theory]
    [InlineData("cat \"$DG_CREDENTIAL_GRANT_FILE\"")]
    [InlineData("cat \"$DG_CREDENTIAL_GRANT_FILE\" >&2")]
    [InlineData(PrintsToken)]
    public async Task Run_ServiceThatPrintsItsGrantTokenFile_LogHoldsTheRedactionMarkerAndNoTokenText(string body)
    {
        WriteToken();
        var interpreter = Open(Entry("\"continuous\":true", body));

        interpreter.Run(new StartJobChild("job:service:job:2", "job", 2) { Service = true, Preflight = true }, _poster);
        var exited = await PostedAsync<ChildExited>(message => message.Key == "job:service:job:2");

        Assert.Equal(0, exited.ExitCode);
        AssertTokenRedactedInLog(LogText());
    }

    [Fact]
    public async Task Run_ScheduledJobWhoseGrantTokenFileIsAbsent_StartsAndRunsWithoutThrowing()
    {
        var interpreter = Open(Entry("\"every\":\"1h\",\"feed\":true", "printf '%s' \"$DG_CREDENTIAL_GRANT_FILE\""));

        var started = Record.Exception(() => interpreter.Run(new StartJobChild("job:run:job:3", "job", 3), _poster));
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 3);

        Assert.Null(started);
        Assert.Equal(0, done.ExitCode);
        Assert.Null(done.FailureReason);
        Assert.Equal(GrantTokenFile.PathOf(_home.Paths.GrantsDir, Prefix), done.Stdout);
        Assert.False(File.Exists(done.Stdout));
    }

    [Fact]
    public async Task Run_FeedJobThatDumpsItsEnvironmentAndCommandLine_NeverShowsTheGrantToken()
    {
        Assert.SkipUnless(File.Exists("/proc/self/cmdline"), "needs /proc");
        var token = WriteToken();
        var interpreter = Open(Entry("\"every\":\"1h\",\"feed\":true", "env; tr '\\0' ' ' < /proc/$$/cmdline; echo \"$0 $*\""));

        interpreter.Run(new StartJobChild("job:run:job:4", "job", 4), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 4);

        Assert.Equal(0, done.ExitCode);
        Assert.Contains($"DG_CREDENTIAL_GRANT_FILE={token}\n", done.Stdout, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, done.Stdout, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, LogText(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_ScheduledJobThatCannotStart_FailureTextHoldsNoGrantToken()
    {
        WriteToken();
        var interpreter = Open("{\"every\":\"1h\",\"argv\":[\"/no/such/program\"],\"cwd\":" + Quote(_cwd) + ",\"enabled\":true,\"grant\":\"" + Prefix + "\"}");

        interpreter.Run(new StartJobChild("job:run:job:5", "job", 5), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 5);

        Assert.NotNull(done.FailureReason);
        Assert.DoesNotContain(Token, done.FailureReason, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, done.ToString(), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_ServicePreflightRefusalWithAGrant_ReasonHoldsNoGrantToken()
    {
        WriteToken();
        var interpreter = Open(Entry("\"continuous\":true", "exit 0").Replace(Quote(_cwd), "\"/no/such/dir\"", StringComparison.Ordinal));

        interpreter.Run(new StartJobChild("job:service:job:6", "job", 6) { Service = true, Preflight = true }, _poster);
        var failed = await PostedAsync<ServiceStartFailed>(message => message.RunId == 6);

        Assert.Equal("cwd does not exist: /no/such/dir", failed.Reason);
        Assert.DoesNotContain(Token, failed.Reason, StringComparison.Ordinal);
        Assert.DoesNotContain(Token, failed.ToString(), StringComparison.Ordinal);
    }

    private async Task<ServiceStartFailed> ServiceRefusedAsync(JobInterpreter interpreter, long runId, bool preflight)
    {
        interpreter.Run(new StartJobChild($"job:service:job:{runId}", "job", runId) { Service = true, Preflight = preflight }, _poster);
        return await PostedAsync<ServiceStartFailed>(message => message.RunId == runId);
    }

    [Fact]
    public async Task Run_ServiceWithAMissingCwd_PostsTheRefusalAsBeforePreflight()
    {
        var interpreter = Open(Entry("\"continuous\":true", "exit 0").Replace(Quote(_cwd), "\"/no/such/dir\"", StringComparison.Ordinal));

        var failed = await ServiceRefusedAsync(interpreter, 7, preflight: true);

        Assert.False(failed.AfterPreflight);
        Assert.Equal(ServiceFailKind.Invalid, failed.Kind);
    }

    [Fact]
    public async Task Run_ServiceWithAMissingGrantTokenFile_PostsTheRefusalAsBeforePreflight()
    {
        var interpreter = Open(Entry("\"continuous\":true", "exit 0"));

        var failed = await ServiceRefusedAsync(interpreter, 8, preflight: true);

        Assert.False(failed.AfterPreflight);
        Assert.StartsWith("grant token file not found: ", failed.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Run_ServiceWhosePidFileNamesALiveProcess_PostsTheConflictAsBeforePreflight()
    {
        WriteToken();
        var pidFile = ServicePidFile.PathOf(_home.Paths.DaemonDir, "job");
        Directory.CreateDirectory(Path.GetDirectoryName(pidFile)!);
        File.WriteAllText(pidFile, Environment.ProcessId.ToString(System.Globalization.CultureInfo.InvariantCulture));
        var interpreter = Open(Entry("\"continuous\":true", "exit 0"));

        var failed = await ServiceRefusedAsync(interpreter, 9, preflight: true);

        Assert.False(failed.AfterPreflight);
        Assert.Equal(ServiceFailKind.Conflict, failed.Kind);
    }

    private void BreakPinCheck()
    {
        Directory.CreateDirectory(_home.Paths.JobsDir);
        File.WriteAllText(_home.Paths.JobSourcesPath, "not json");
    }

    [Fact]
    public async Task Run_ServiceWhosePinCheckFailsAtLaunch_PostsTheFailureAsAfterPreflight()
    {
        WriteToken();
        BreakPinCheck();
        var interpreter = Open(Entry("\"continuous\":true", "exit 0"));

        var failed = await ServiceRefusedAsync(interpreter, 10, preflight: true);

        Assert.True(failed.AfterPreflight);
        Assert.Contains("is not valid JSON", failed.Reason, StringComparison.Ordinal);
        Assert.Empty(_poster.All.OfType<ChildExited>());
    }

    [Fact]
    public async Task Run_ServiceWhoseBoundCredentialReadFailsAfterPreflight_PostsTheFailureAsAfterPreflight()
    {
        WriteToken();
        var reads = 0;
        var interpreter = Open(
            Entry("\"continuous\":true", "exit 0", ",\"credentials\":[\"api-key\"],\"credentialEnv\":{\"API_KEY\":\"api-key\"}"),
            credential: _ => reads++ == 0 ? "bound-value-1f3a9c" : null
        );

        var failed = await ServiceRefusedAsync(interpreter, 11, preflight: true);

        Assert.True(failed.AfterPreflight);
        Assert.StartsWith("credential api-key is missing", failed.Reason, StringComparison.Ordinal);
    }

    [Fact]
    public async Task ServiceStartRequested_FirstLaunchFailsThenTheFaultClears_TheServiceRunsAfterTheBackoffTimer()
    {
        WriteToken();
        BreakPinCheck();
        var interpreter = Open(Entry("\"continuous\":true", "sleep 30"));
        var config = JsJson.Parse(
            Encoding.UTF8.GetBytes("{\"jobs\":{\"job\":{\"continuous\":true,\"argv\":[\"/bin/sh\",\"-c\",\"sleep 30\"],\"cwd\":" + Quote(_cwd) + ",\"enabled\":false,\"grant\":\"" + Prefix + "\"}}}")
        );
        var rig = new ReducerHarness(TestStates.Start(), interpreters: [interpreter]) { Facts = new MessageFacts(TestStates.Epoch) { JobsConfig = config } };

        rig.Send(new ServiceStartRequested("job") { RequestId = 5 });
        var failed = await RigPostedAsync<ServiceStartFailed>(rig);
        rig.Send(failed);

        var waiting = rig.State.Services.Get("job")!;
        Assert.Equal(ServiceRunState.Backoff, waiting.State);
        Assert.Equal(200, Assert.Single(rig.Effects.OfType<Respond>(), respond => respond.RequestId == 5).Response.Status);
        File.Delete(_home.Paths.JobSourcesPath);

        rig.Send(new TimerFired(waiting.BackoffKey));
        rig.Send(await RigPostedAsync<JobChildStarted>(rig));

        var running = rig.State.Services.Get("job")!;
        Assert.Equal(ServiceRunState.Running, running.State);
        Assert.True(running.Launched);
        Assert.True(running.Pid > 0);
        Assert.True(ProcessAlive.Is(running.Pid!.Value));
        Assert.Equal(1, running.Restarts);
    }
}
