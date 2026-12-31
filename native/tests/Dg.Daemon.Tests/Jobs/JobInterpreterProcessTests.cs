using System.Collections.Concurrent;
using System.Diagnostics;
using System.Text;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.Dispatch;
using Dg.Daemon.Jobs;
using Dg.Daemon.Services;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.UnsupportedOSPlatform("windows")]
public sealed class JobInterpreterProcessTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(30);
    private readonly StoreHome _home = new();
    private readonly string _cwd = Directory.CreateTempSubdirectory("dg-job-proc-").FullName;
    private readonly Poster _poster = new();
    private readonly List<JobInterpreter> _interpreters = [];
    private readonly ConcurrentQueue<string> _warnings = new();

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

    private JobInterpreter Open(string entryJson)
    {
        var config = JsJson.Parse(Encoding.UTF8.GetBytes("{\"jobs\":{\"job\":" + entryJson.Replace("$CWD", _cwd.Replace("\\", "\\\\", StringComparison.Ordinal), StringComparison.Ordinal) + "}}"));
        var interpreter = new JobInterpreter(
            new JobInterpreterSeams
            {
                Paths = _home.Paths,
                Environment = new Dictionary<string, string?> { ["PATH"] = "/usr/bin:/bin", ["HOME"] = _home.Root },
                LoadConfig = () => config,
                DaemonUrl = () => "http://127.0.0.1:4100",
                ReadCredential = _ => null,
                Warn = _warnings.Enqueue,
            }
        );
        _interpreters.Add(interpreter);
        return interpreter;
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

    private string LogPath => Path.Combine(_home.Paths.LogDir, "service-job.log");

    [Fact]
    public async Task Run_GrandchildKeepsStdoutOpen_FinishPostsAfterTheDrainGraceWithTheOutputSoFar()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","/bin/sleep 30 & printf early"],"cwd":"$CWD","enabled":true,"feed":true}""");
        var clock = Stopwatch.StartNew();

        interpreter.Run(new StartJobChild("job:run:job:1", "job", 1), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 1);

        Assert.Equal("early", done.Stdout);
        Assert.Equal(0, done.ExitCode);
        Assert.InRange(clock.Elapsed, TimeSpan.FromMilliseconds(Supervisor.StdoutDrainGraceMs), TimeSpan.FromSeconds(20));
    }

    [Fact]
    public async Task Run_ChildThatIgnoresSigterm_IsKilledAfterTheGraceAndReportsATimeout()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","trap '' TERM; while :; do /bin/sleep 1; done"],"cwd":"$CWD","enabled":true,"feed":true,"timeoutMs":600000}""");
        interpreter.Run(new StartJobChild("job:run:job:2", "job", 2), _poster);
        var pid = (await PostedAsync<JobChildStarted>(message => message.Key == "job:run:job:2")).Pid;

        interpreter.Run(new KillChild("job:run:job:2", DispatchLimits.KillGraceMs), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 2);

        Assert.True(done.TimedOut);
        Assert.False(done.OutputTruncated);
        Assert.False(ProcessAlive.Is(pid));
    }

    [Fact]
    public async Task Run_PlainJobOverALogNearTheCap_RotatesAndKeepsTheLogUnderTheCap()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Directory.CreateDirectory(_home.Paths.LogDir);
        File.WriteAllBytes(LogPath, new byte[Supervisor.MaxLogBytes - 100_000]);
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","/usr/bin/head -c 1000000 /dev/zero | /usr/bin/tr '\\0' 'x'"],"cwd":"$CWD","enabled":true}""");

        interpreter.Run(new StartJobChild("job:run:job:3", "job", 3), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 3);

        Assert.Equal(0, done.ExitCode);
        Assert.True(new FileInfo(LogPath).Length <= Supervisor.MaxLogBytes);
        Assert.True(File.Exists(LogPath + ".1"));
    }

    [Fact]
    public async Task Run_LogWriteThatFails_KeepsDrainingThePipeSoTheChildExits()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Directory.CreateDirectory(_home.Paths.LogDir);
        File.WriteAllBytes(LogPath, new byte[Supervisor.MaxLogBytes - 100_000]);
        Directory.CreateDirectory(LogPath + ".1");
        var interpreter = Open("""{"every":"1h","argv":["/bin/sh","-c","/usr/bin/head -c 1000000 /dev/zero | /usr/bin/tr '\\0' 'x'"],"cwd":"$CWD","enabled":true}""");

        interpreter.Run(new StartJobChild("job:run:job:9", "job", 9), _poster);
        var done = await PostedAsync<JobRunFinished>(finished => finished.RunId == 9);

        Assert.Equal(0, done.ExitCode);
        Assert.Single(_warnings, warning => warning.Contains("job", StringComparison.Ordinal));
    }

    [Fact]
    public async Task Run_ServiceWithAStalePidFile_ReplacesItAndRemovesItAfterTheExit()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var pidFile = ServicePidFile.PathOf(_home.Paths.DaemonDir, "job");
        Directory.CreateDirectory(Path.GetDirectoryName(pidFile)!);
        File.WriteAllText(pidFile, "999999");
        var interpreter = Open("""{"continuous":true,"argv":["/bin/sh","-c","exit 3"],"cwd":"$CWD","enabled":true}""");

        interpreter.Run(new StartJobChild("job:service:job:4", "job", 4) { Service = true, Preflight = true }, _poster);
        var exited = await PostedAsync<ChildExited>(message => message.Key == "job:service:job:4");

        Assert.Equal(3, exited.ExitCode);
        Assert.False(File.Exists(pidFile));
    }

    [Fact]
    public async Task Run_ServiceWhoseCwdIsMissing_PostsAStartFailureWithTheBunText()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var interpreter = Open("""{"continuous":true,"argv":["/bin/sh","-c","exit 0"],"cwd":"/no/such/dir","enabled":true}""");

        interpreter.Run(new StartJobChild("job:service:job:5", "job", 5) { Service = true, Preflight = true }, _poster);
        var failed = await PostedAsync<ServiceStartFailed>(message => message.RunId == 5);

        Assert.Equal("cwd does not exist: /no/such/dir", failed.Reason);
    }

    [Fact]
    public async Task Run_ServiceWhosePidFileIsADirectory_PostsAnInvalidStartFailure()
    {
        var pidFile = ServicePidFile.PathOf(_home.Paths.DaemonDir, "job");
        Directory.CreateDirectory(pidFile);
        var interpreter = Open("""{"continuous":true,"argv":["/bin/sh","-c","exit 0"],"cwd":"$CWD","enabled":true}""");

        interpreter.Run(new StartJobChild("job:service:job:6", "job", 6) { Service = true, Preflight = true }, _poster);
        var failed = await PostedAsync<ServiceStartFailed>(message => message.RunId == 6);

        Assert.Equal(ServiceFailKind.Invalid, failed.Kind);
        Assert.NotEmpty(failed.Reason);
        Assert.Empty(_poster.All.OfType<JobChildStarted>());
    }

    [Fact]
    public async Task Run_ServiceWhosePidFileWriteThrows_FailsTheStartKillsTheChildAndReleasesTheLogFile()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "open descriptors are read from /proc");
        Directory.CreateDirectory(ServicePidFile.PathOf(_home.Paths.DaemonDir, "job"));
        var logFile = Path.GetFullPath(JobLauncher.LogFile(_home.Paths.LogDir, "job"));
        const string Marker = "dg-leak-marker-8f31";
        var interpreter = Open("{\"continuous\":true,\"argv\":[\"/bin/sh\",\"-c\",\"/bin/sleep 300; : " + Marker + "\"],\"cwd\":\"$CWD\",\"enabled\":true}");

        interpreter.Run(new StartJobChild("job:service:job:8", "job", 8) { Service = true, Preflight = false }, _poster);
        var failed = await PostedAsync<ServiceStartFailed>(message => message.RunId == 8);

        Assert.Equal(ServiceFailKind.Invalid, failed.Kind);
        Assert.Empty(_poster.All.OfType<JobChildStarted>());
        await ChildGoneAsync(Marker);
        Assert.True(File.Exists(logFile));
        var open = new DirectoryInfo("/proc/self/fd").EnumerateFileSystemInfos().Select(fd => fd.LinkTarget).Where(target => target == logFile);
        Assert.Empty(open);
        using var exclusive = new FileStream(logFile, FileMode.Open, FileAccess.ReadWrite, FileShare.None);
    }

    private static async Task ChildGoneAsync(string marker)
    {
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            var lookup = ProcessLauncher.Capture(new ProcessStart("/usr/bin/pgrep", ["-f", marker]), TimeSpan.FromSeconds(10));
            if (lookup.Status == 1)
                return;
            await Task.Delay(50, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException("the service child outlived the failed start");
    }

    [Fact]
    public async Task Run_JobWhoseConfigReadThrows_PostsAFinishedRunWithTheFailureReason()
    {
        var interpreter = new JobInterpreter(
            new JobInterpreterSeams
            {
                Paths = _home.Paths,
                Environment = new Dictionary<string, string?> { ["PATH"] = "/usr/bin:/bin", ["HOME"] = _home.Root },
                LoadConfig = () => throw new IOException("config read broke"),
                DaemonUrl = () => "http://127.0.0.1:4100",
                ReadCredential = _ => null,
            }
        );
        _interpreters.Add(interpreter);

        interpreter.Run(new StartJobChild("job:run:job:7", "job", 7), _poster);
        var finished = await PostedAsync<JobRunFinished>(message => message.RunId == 7);

        Assert.Contains("config read broke", finished.FailureReason, StringComparison.Ordinal);
    }
}
