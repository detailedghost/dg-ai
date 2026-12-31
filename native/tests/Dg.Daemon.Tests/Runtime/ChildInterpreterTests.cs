using Dg.Daemon.Tests.Rig;
using System.Collections.Concurrent;
using System.Text;
using Dg.Core.Credentials;
using Dg.Core.Process;

namespace Dg.Daemon.Tests.Runtime;

public sealed class ChildInterpreterTests : IDisposable
{
    private static readonly TimeSpan Limit = TimeSpan.FromSeconds(15);

    private readonly ChildInterpreter _interpreter = new();
    private readonly CollectingPoster _poster = new();
    private readonly string _dir = Directory.CreateTempSubdirectory("dg-child-").FullName;

    public void Dispose()
    {
        _interpreter.Dispose();
        Directory.Delete(_dir, recursive: true);
    }

    private sealed class CollectingPoster : IMessagePoster
    {
        private readonly ConcurrentQueue<IDaemonMessage> _messages = new();

        public IReadOnlyList<IDaemonMessage> All => [.. _messages];

        public void Post(IDaemonMessage message) => _messages.Enqueue(message);
    }

    private static ProcessStart Sh(string script, IReadOnlyDictionary<string, string?>? environment = null) =>
        new("/bin/sh", ["-c", script]) { Environment = environment ?? new Dictionary<string, string?>(), Cwd = "/tmp" };

    private async Task<ChildExited> ExitAsync(string key)
    {
        var deadline = DateTime.UtcNow + Limit;
        while (DateTime.UtcNow < deadline)
        {
            if (_poster.All.OfType<ChildExited>().FirstOrDefault(exited => exited.Key == key) is { } found)
                return found;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
        throw new TimeoutException($"child {key} never exited");
    }

    private string Output(string key, ChildStream stream) =>
        Encoding.UTF8.GetString(
            [.. _poster.All.OfType<ChildOutput>().Where(output => output.Key == key && output.Stream == stream).SelectMany(output => output.Data.ToArray())]
        );

    private int Outputs(string key) => _poster.All.OfType<ChildOutput>().Count(output => output.Key == key);

    private bool Exited(string key) => _poster.All.OfType<ChildExited>().Any(exited => exited.Key == key);

    private string Tool(string name, string body)
    {
        var path = Path.Combine(_dir, name);
        File.WriteAllText(path, body);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return path;
    }

    private async Task<bool> WaitAsync(Func<bool> condition, TimeSpan limit)
    {
        var deadline = DateTime.UtcNow + limit;
        while (DateTime.UtcNow < deadline)
        {
            if (condition())
                return true;
            await Task.Delay(25, TestContext.Current.CancellationToken);
        }
        return condition();
    }

    [Fact]
    public async Task Run_StartChild_PostsStdoutStderrAndTheExitCodeInOrder()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");

        _interpreter.Run(new StartChild("c1", Sh("printf out; printf err >&2; exit 3")), _poster);
        var exited = await ExitAsync("c1");

        Assert.Equal(3, exited.ExitCode);
        Assert.Equal("out", Output("c1", ChildStream.Stdout));
        Assert.Equal("err", Output("c1", ChildStream.Stderr));
        Assert.True(_poster.All.Last() is ChildExited, "the exit message came before the last output");
    }

    [Fact]
    public async Task Run_StartChild_GivesTheChildExactlyTheEnvironmentOfTheStartRecord()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var start = new ProcessStart("/usr/bin/env", []) { Environment = new Dictionary<string, string?> { ["ONLY_THIS"] = "1" }, Cwd = "/tmp" };

        _interpreter.Run(new StartChild("c2", start), _poster);
        await ExitAsync("c2");

        Assert.Equal("ONLY_THIS=1\n", ChildEnvironmentOutput.WithoutPlatformAdditions(Output("c2", ChildStream.Stdout)));
    }

    [Fact]
    public async Task Run_StartChildWithValues_ScrubsAValueSplitAcrossTwoChunksBeforeAnyMessage()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var start = new StartChild("c3", Sh("printf 'start fixture-exec'; sleep 0.4; printf -- '-value-9c41e7 end\\n'")) { Values = [new Secret("fixture-exec-value-9c41e7")] };

        _interpreter.Run(start, _poster);
        await ExitAsync("c3");

        Assert.Equal("start [redacted] end\n", Output("c3", ChildStream.Stdout));
    }

    [Fact]
    public async Task Run_StartChildWithValues_FlushesTheHeldTailBeforeTheExitMessage()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var start = new StartChild("c4", Sh("printf 'prompt> fixture-exec'")) { Values = [new Secret("fixture-exec-value-9c41e7")] };

        _interpreter.Run(start, _poster);
        await ExitAsync("c4");

        Assert.Equal("prompt> fixture-exec", Output("c4", ChildStream.Stdout));
        Assert.IsType<ChildExited>(_poster.All.Last());
    }

    [Fact]
    public async Task Run_KillChild_EndsTheWholeGroupAndPostsTheExit()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var pids = Path.Combine(_dir, "pids");
        _interpreter.Run(new StartChild("c5", Sh($"sleep 300 & echo \"$$ $!\" > {pids}; wait")), _poster);
        Assert.True(await WaitAsync(() => File.Exists(pids) && File.ReadAllText(pids).Trim().Split(' ').Length == 2, TimeSpan.FromSeconds(10)));
        var group = File.ReadAllText(pids).Trim().Split(' ').Select(int.Parse).ToArray();

        _interpreter.Run(new KillChild("c5"), _poster);
        await ExitAsync("c5");

        Assert.True(await WaitAsync(() => group.All(pid => !ProcessAlive.Is(pid)), TimeSpan.FromSeconds(5)));
    }

    [Fact]
    public async Task Run_KillChildOfAProcessThatIgnoresSigterm_SendsSigkillAfterTheTwoSecondGrace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var pidFile = Path.Combine(_dir, "stubborn");
        _interpreter.Run(new StartChild("c6", Sh($"trap '' TERM; echo $$ > {pidFile}; while :; do sleep 1; done")), _poster);
        Assert.True(await WaitAsync(() => File.Exists(pidFile) && File.ReadAllText(pidFile).Trim().Length > 0, TimeSpan.FromSeconds(10)));
        var pid = int.Parse(File.ReadAllText(pidFile).Trim());
        var started = DateTime.UtcNow;

        _interpreter.Run(new KillChild("c6"), _poster);
        await ExitAsync("c6");

        Assert.False(ProcessAlive.Is(pid));
        Assert.True(DateTime.UtcNow - started >= TimeSpan.FromMilliseconds(1500), "SIGKILL came before the grace window");
        Assert.True(DateTime.UtcNow - started < TimeSpan.FromSeconds(6), "the child outlived the grace window by too much");
    }

    [Fact]
    public async Task Run_ChildThatWritesMoreThanTheWindow_PostsNoMoreOutputUntilEachChunkIsAcked()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int total = 2 * 1024 * 1024;
        _interpreter.Run(new StartChild("c7", Sh($"head -c {total} /dev/zero | tr '\\0' x")), _poster);
        Assert.True(await WaitAsync(() => Outputs("c7") == ChildInterpreter.OutputWindow, TimeSpan.FromSeconds(10)));
        await Task.Delay(300, TestContext.Current.CancellationToken);

        Assert.Equal(ChildInterpreter.OutputWindow, Outputs("c7"));
        Assert.False(Exited("c7"), "the child finished while its output waited for acks");

        var acked = 0;
        var deadline = DateTime.UtcNow + Limit;
        while (!Exited("c7") && DateTime.UtcNow < deadline)
        {
            for (var posted = Outputs("c7"); acked < posted; acked++)
                _interpreter.Run(new AckChildOutput("c7"), _poster);
            await Task.Delay(5, TestContext.Current.CancellationToken);
        }
        Assert.Equal(0, (await ExitAsync("c7")).ExitCode);
        Assert.Equal(total, Output("c7", ChildStream.Stdout).Length);
    }

    [Fact]
    public async Task Run_KillChildWhileItsOutputWaitsForAnAck_EndsTheChildAndPostsNoMoreOutput()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        _interpreter.Run(new StartChild("c8", Sh("yes")), _poster);
        Assert.True(await WaitAsync(() => Outputs("c8") == ChildInterpreter.OutputWindow, TimeSpan.FromSeconds(10)));

        _interpreter.Run(new KillChild("c8"), _poster);
        await ExitAsync("c8");

        Assert.Equal(ChildInterpreter.OutputWindow, Outputs("c8"));
    }

    [Fact]
    public async Task Run_StartChildWithABareNameAndNoPathInTheEnvironment_FindsItOnTheDaemonPath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        var start = new ProcessStart("true", []) { Environment = new Dictionary<string, string?>(), Cwd = "/tmp" };

        _interpreter.Run(new StartChild("c9", start), _poster);

        Assert.Equal(0, (await ExitAsync("c9")).ExitCode);
    }

    [Fact]
    public async Task Run_StartChildWithAPathInTheEnvironment_SearchesOnlyThatPath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Tool("dg-child-tool", "#!/bin/sh\necho from-tool\n");
        var found = new ProcessStart("dg-child-tool", []) { Environment = new Dictionary<string, string?> { ["PATH"] = _dir }, Cwd = "/tmp" };
        var missing = new ProcessStart("true", []) { Environment = new Dictionary<string, string?> { ["PATH"] = "/nonexistent" }, Cwd = "/tmp" };

        _interpreter.Run(new StartChild("c10", found), _poster);
        await ExitAsync("c10");

        Assert.Equal("from-tool\n", Output("c10", ChildStream.Stdout));
        Assert.Throws<ProcessLaunchException>(() => _interpreter.Run(new StartChild("c11", missing), _poster));
    }

    [Fact]
    public async Task Run_StartChildWithARelativeProgram_ResolvesItAgainstTheCwd()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Tool("relative-tool", "#!/bin/sh\necho relative\n");
        var start = new ProcessStart("./relative-tool", []) { Environment = new Dictionary<string, string?>(), Cwd = _dir };

        _interpreter.Run(new StartChild("c12", start), _poster);
        await ExitAsync("c12");

        Assert.Equal("relative\n", Output("c12", ChildStream.Stdout));
    }

    private const int ReadChunk = 64 * 1024;

    private long OutputBytes(string key) =>
        _poster.All.OfType<ChildOutput>().Where(output => output.Key == key).Sum(output => (long)output.Data.Length);

    private async Task AckUntilExitedAsync(string key)
    {
        var acked = 0;
        var deadline = DateTime.UtcNow + Limit;
        while (!Exited(key) && DateTime.UtcNow < deadline)
        {
            for (var posted = Outputs(key); acked < posted; acked++)
                _interpreter.Run(new AckChildOutput(key), _poster);
            await Task.Delay(5, TestContext.Current.CancellationToken);
        }
    }

    [Fact]
    public async Task Run_ChildThatWritesFourMiB_StaysUnderTheWindowWhileAcksAreWithheldAndFinishesOnceAcked()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int total = 4 * 1024 * 1024;
        _interpreter.Run(new StartChild("w1", Sh($"head -c {total} /dev/zero | tr '\\0' x")), _poster);
        Assert.True(await WaitAsync(() => Outputs("w1") == ChildInterpreter.OutputWindow, TimeSpan.FromSeconds(10)));
        await Task.Delay(400, TestContext.Current.CancellationToken);

        Assert.True(Outputs("w1") <= ChildInterpreter.OutputWindow, $"{Outputs("w1")} messages posted");
        Assert.True(OutputBytes("w1") <= (long)ChildInterpreter.OutputWindow * ReadChunk, $"{OutputBytes("w1")} bytes posted");
        Assert.True(OutputBytes("w1") < total);
        Assert.False(Exited("w1"), "the child finished while every ack was withheld");

        await AckUntilExitedAsync("w1");

        Assert.Equal(0, (await ExitAsync("w1")).ExitCode);
        Assert.Equal(total, OutputBytes("w1"));
        Assert.True(_poster.All.Last() is ChildExited, "the exit message came before the last output");
    }

    [Fact]
    public async Task Run_ChildThatWritesWithYesAndHeadFourMiB_StopsAtTheWindowOnBothStreams()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        const int total = 4 * 1024 * 1024;
        _interpreter.Run(new StartChild("w2", Sh($"yes | head -c {total}; yes err | head -c {total} >&2")), _poster);
        Assert.True(await WaitAsync(() => Outputs("w2") == ChildInterpreter.OutputWindow, TimeSpan.FromSeconds(10)));
        await Task.Delay(300, TestContext.Current.CancellationToken);

        Assert.True(Outputs("w2") <= ChildInterpreter.OutputWindow);
        Assert.True(OutputBytes("w2") <= (long)ChildInterpreter.OutputWindow * ReadChunk);
        Assert.False(Exited("w2"));

        await AckUntilExitedAsync("w2");

        Assert.Equal(0, (await ExitAsync("w2")).ExitCode);
        Assert.Equal(2L * total, OutputBytes("w2"));
    }

    [Fact]
    public async Task Run_KillChildWhileThePumpWaitsForACredit_PostsTheExitInsideTheGraceAndLeavesTheGroupGone()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var pids = Path.Combine(_dir, "wait-pids");
        _interpreter.Run(new StartChild("w3", Sh($"sleep 300 & echo \"$$ $!\" > {pids}; yes")), _poster);
        Assert.True(await WaitAsync(() => Outputs("w3") == ChildInterpreter.OutputWindow && File.Exists(pids) && File.ReadAllText(pids).Trim().Split(' ').Length == 2, TimeSpan.FromSeconds(10)));
        await Task.Delay(200, TestContext.Current.CancellationToken);
        var group = File.ReadAllText(pids).Trim().Split(' ').Select(int.Parse).ToArray();
        var started = DateTime.UtcNow;

        _interpreter.Run(new KillChild("w3"), _poster);
        await ExitAsync("w3");

        Assert.True(DateTime.UtcNow - started < TimeSpan.FromMilliseconds(ChildInterpreter.DefaultGraceMs), "the exit waited out the grace");
        Assert.True(_poster.All.Last() is ChildExited);
        Assert.True(await WaitAsync(() => group.All(pid => !ProcessAlive.Is(pid)), TimeSpan.FromSeconds(5)));
        Assert.Equal(ChildInterpreter.OutputWindow, Outputs("w3"));
    }

    [Fact]
    public async Task Run_StartChildWithAShProgramAndAnEmptyEnvironment_StartsAndExitsZero()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var start = new ProcessStart("sh", ["-c", "exit 0"]) { Environment = new Dictionary<string, string?>(), Cwd = "/tmp" };

        _interpreter.Run(new StartChild("p1", start), _poster);

        Assert.Equal(0, (await ExitAsync("p1")).ExitCode);
    }

    [Fact]
    public async Task Run_StartChildWithAPathInTheEnvironment_ResolvesABareNameInThatDirectory()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Tool("only-here", "#!/bin/sh\necho resolved\n");
        var start = new ProcessStart("only-here", []) { Environment = new Dictionary<string, string?> { ["PATH"] = _dir }, Cwd = "/tmp" };

        _interpreter.Run(new StartChild("p2", start), _poster);
        await ExitAsync("p2");

        Assert.Equal("resolved\n", Output("p2", ChildStream.Stdout));
    }

    [Fact]
    public void Run_StartChildWithAPathToAMissingDirectory_FailsToStartAndPostsNothing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        var start = new ProcessStart("true", []) { Environment = new Dictionary<string, string?> { ["PATH"] = Path.Combine(_dir, "missing") }, Cwd = "/tmp" };

        Assert.Throws<ProcessLaunchException>(() => _interpreter.Run(new StartChild("p3", start), _poster));
        Assert.Empty(_poster.All);
    }

    [Fact]
    public async Task Run_StartChildWithARelativeProgramWhileTheDaemonCwdIsElsewhere_RunsTheToolInTheRequestCwd()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        Tool("tool", "#!/bin/sh\npwd\n");
        Assert.NotEqual(_dir, Environment.CurrentDirectory);
        var start = new ProcessStart("./tool", []) { Environment = new Dictionary<string, string?>(), Cwd = _dir };

        _interpreter.Run(new StartChild("p4", start), _poster);
        await ExitAsync("p4");

        Assert.Equal(_dir + "\n", Output("p4", ChildStream.Stdout));
    }

    [Fact]
    public void Run_StartChildWithAFileThatIsNotExecutable_FailsToStart()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX permissions");
        var path = Path.Combine(_dir, "plain");
        File.WriteAllText(path, "#!/bin/sh\necho no\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite);

        Assert.Throws<ProcessLaunchException>(() => _interpreter.Run(new StartChild("p5", new ProcessStart(path, []) { Environment = new Dictionary<string, string?>(), Cwd = "/tmp" }), _poster));
        Assert.Throws<ProcessLaunchException>(() => _interpreter.Run(new StartChild("p6", new ProcessStart("./plain", []) { Environment = new Dictionary<string, string?>(), Cwd = _dir }), _poster));
        Assert.Empty(_poster.All);
    }

    [Fact]
    public void Resolve_BareProgramWithAnExplicitlyNullPath_FailsInsteadOfUsingTheDaemonPath()
    {
        var start = new ProcessStart("git", []) { Environment = new Dictionary<string, string?> { ["PATH"] = null }, Cwd = _dir };

        Assert.Throws<ProcessLaunchException>(() => ChildInterpreter.Resolve(start));
    }

    [Theory]
    [InlineData(false)]
    [InlineData(true)]
    public async Task Run_StartChildWithABareEnv_ShowsOnlyTheRequestedKeysAndNeverAddsPath(bool withKey)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX tools");
        var environment = withKey ? new Dictionary<string, string?> { ["ONLY_KEY"] = "v" } : new Dictionary<string, string?>();
        var start = new ProcessStart("env", []) { Environment = environment, Cwd = "/tmp" };

        _interpreter.Run(new StartChild("p7", start), _poster);
        await ExitAsync("p7");

        Assert.Equal(withKey ? "ONLY_KEY=v\n" : "", ChildEnvironmentOutput.WithoutPlatformAdditions(Output("p7", ChildStream.Stdout)));
    }

    [Fact]
    public void Run_AckChildOutputForAnUnknownKey_IsANoOp()
    {
        var result = _interpreter.Run(new AckChildOutput("never-started"), _poster);

        Assert.Null(result);
        Assert.Empty(_poster.All);
    }

    [Fact]
    public void Run_KillChildForAnUnknownKey_IsANoOp()
    {
        var result = _interpreter.Run(new KillChild("never-started"), _poster);

        Assert.Null(result);
        Assert.Empty(_poster.All);
    }

    [Fact]
    public void Handles_OnlyTheChildEffects()
    {
        Assert.True(_interpreter.Handles(new StartChild("k", Sh("true"))));
        Assert.True(_interpreter.Handles(new KillChild("k")));
        Assert.True(_interpreter.Handles(new AckChildOutput("k")));
        Assert.False(_interpreter.Handles(new StopTimerProbe()));
    }

    private sealed record StopTimerProbe : IDaemonEffect;

    private int RawSum(string key) => _poster.All.OfType<ChildOutput>().Where(output => output.Key == key).Sum(output => output.RawLength);

    private string Text(string key) =>
        Encoding.UTF8.GetString([.. _poster.All.OfType<ChildOutput>().Where(output => output.Key == key).SelectMany(output => output.Data.ToArray())]);

    [Fact]
    public async Task Run_StartChildWithDrainGrace_PostsChildWaitedOnceAndBeforeChildExited()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");

        _interpreter.Run(new StartChild("w1", Sh("printf out")) { DrainGraceMs = 500 }, _poster);
        await ExitAsync("w1");

        var messages = _poster.All.Where(message => message is ChildWaited { Key: "w1" } or ChildExited { Key: "w1" }).ToList();
        Assert.Equal(2, messages.Count);
        Assert.IsType<ChildWaited>(messages[0]);
        Assert.IsType<ChildExited>(messages[1]);
    }

    [Fact]
    public async Task Run_StartChildWithDrainGraceAndADescendantHoldingTheOutput_PostsChildWaitedBeforeTheDrainEndsTheExit()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");

        _interpreter.Run(new StartChild("w2", Sh("printf out; sleep 20 &")) { DrainGraceMs = 300 }, _poster);
        Assert.True(await WaitAsync(() => _poster.All.OfType<ChildWaited>().Any(waited => waited.Key == "w2"), Limit));
        Assert.False(Exited("w2"));
        await ExitAsync("w2");

        var all = _poster.All;
        Assert.Single(all.OfType<ChildWaited>(), waited => waited.Key == "w2");
        Assert.True(all.ToList().FindIndex(message => message is ChildWaited) < all.ToList().FindIndex(message => message is ChildExited));
    }

    [Fact]
    public async Task Run_KillChildWithADetachedDescendantHoldingTheOutput_StillPostsTheExit()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "setsid");
        var pid = Path.Combine(_dir, "pid");
        _interpreter.Run(new StartChild("d1", Sh($"setsid sleep 30 & echo $! > {pid}; wait")), _poster);
        Assert.True(await WaitAsync(() => File.Exists(pid) && File.ReadAllText(pid).Trim().Length > 0, TimeSpan.FromSeconds(10)));
        var detached = int.Parse(File.ReadAllText(pid).Trim(), System.Globalization.CultureInfo.InvariantCulture);
        try
        {
            _interpreter.Run(new KillChild("d1", GraceMs: 100), _poster);

            Assert.True(await WaitAsync(() => Exited("d1"), TimeSpan.FromSeconds(5)));
        }
        finally
        {
            ProcessLauncher.KillTree(detached, TimeSpan.Zero);
        }
    }

    [Fact]
    public async Task Run_StartChildWithoutDrainGrace_PostsNoChildWaited()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");

        _interpreter.Run(new StartChild("w3", Sh("printf out")), _poster);
        await ExitAsync("w3");

        Assert.Empty(_poster.All.OfType<ChildWaited>());
    }

    [Fact]
    public async Task Run_ChildWritingInvalidUtf8_PostsRawByteCountsThatSumToTheBytesWrittenWhileTheTextIsReplacementCharacters()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");

        _interpreter.Run(new StartChild("r1", Sh("head -c 100000 /dev/zero | tr '\\0' '\\377'")), _poster);
        await AckUntilExitedAsync("r1");
        await ExitAsync("r1");

        Assert.Equal(100_000, RawSum("r1"));
        Assert.Equal(new string('\uFFFD', 100_000), Text("r1"));
    }

    [Fact]
    public async Task Run_ChildWhoseMultiByteSequenceSplitsAcrossReads_CarriesTheFirstReadRawBytesIntoTheNextMessage()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");

        _interpreter.Run(new StartChild("r2", Sh("printf '\\342\\202'; sleep 0.4; printf '\\254'")), _poster);
        await ExitAsync("r2");

        var output = Assert.Single(_poster.All.OfType<ChildOutput>(), message => message.Key == "r2");
        Assert.Equal("\u20AC", Text("r2"));
        Assert.Equal(3, output.RawBytes);
        Assert.Equal(3, RawSum("r2"));
    }

    [Theory]
    [InlineData("printf 'fixture-exec'", 12)]
    [InlineData("printf 'prompt> fixture-exec'", 20)]
    [InlineData("printf 'fixture-exec'; sleep 0.4; printf ' more\\n'", 18)]
    public async Task Run_ChildWithASecretPrefixHeldByTheScrubber_StillSumsTheRawBytesExactlyAfterTheFlush(string script, int written)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var start = new StartChild("r3", Sh(script)) { Values = [new Secret("fixture-exec-value-9c41e7")] };

        _interpreter.Run(start, _poster);
        await ExitAsync("r3");

        Assert.Equal(written, RawSum("r3"));
    }

    [Fact]
    public async Task Run_ChildWhoseLastHeldBytesScrubToNothing_StillReportsTheirRawCount()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX shell");
        var start = new StartChild("r4", Sh("printf aaaa; sleep 0.4; printf a")) { Values = [new Secret("aaaa")] };

        _interpreter.Run(start, _poster);
        await ExitAsync("r4");

        Assert.Equal(5, RawSum("r4"));
    }
}
