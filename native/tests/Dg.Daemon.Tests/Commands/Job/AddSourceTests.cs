using System.Collections.Immutable;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using Dg.Daemon.Jobs;
using Dg.Daemon.Tests.Jobs;
using Dg.Daemon.Commands.Job;

namespace Dg.Daemon.Tests.Commands.Job;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class AddSourceTests : IDisposable
{
    private readonly List<IDisposable> _owned = [];

    public void Dispose()
    {
        foreach (var item in _owned)
            item.Dispose();
    }

    private T Own<T>(T item)
        where T : IDisposable
    {
        _owned.Add(item);
        return item;
    }

    private SourceRig Rig(string? sharedHome = null)
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows() && GitRepo.Available, "needs git and POSIX modes");
        return Own(new SourceRig(sharedHome));
    }

    private GitRepo Repo(string dg, IReadOnlyDictionary<string, string>? files = null) => Own(GitRepo.Create(dg, files));

    private static string CloneDirOf(SourceRig rig, string source) => Path.Combine(rig.Lifecycle.Paths.JobsDir, source);

    private static void AssertNothingAdded(SourceRig rig, string source, string job)
    {
        Assert.False(Path.Exists(CloneDirOf(rig, source)), "clone folder");
        Assert.False(Path.Exists(Path.Combine(rig.Lifecycle.Paths.JobStateRoot, job)), "state folder");
        Assert.DoesNotContain($"\"{job}\"", rig.ConfigText);
        Assert.DoesNotContain($"\"{source}\"", rig.SourcesText);
    }

    [Fact]
    public async Task JobAdd_GitSourceWithYes_StoresTheShaAndTheTreeIdAndPrintsTheAddedLines()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(0, exit);
        Assert.Contains($"added jobs from \"src\" at {repo.Head[..12]}: bot\nnext: dg job enable bot\n", rig.Stdout);
        var record = JsonDocument.Parse(rig.SourcesText).RootElement.GetProperty("src");
        Assert.Equal(repo.Head, record.GetProperty("sha").GetString());
        Assert.Equal(repo.Tree, record.GetProperty("tree").GetString());
        Assert.Equal(repo.Url, record.GetProperty("url").GetString());
        Assert.Contains("\"bot\"", rig.ConfigText);
        Assert.True(Directory.Exists(Path.Combine(rig.Lifecycle.Paths.JobStateRoot, "bot")));
    }

    [Fact]
    public async Task JobAdd_GitSourceAtATag_StoresTheRefAndTheTagCommit()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());
        GitRepo.Run(repo.Dir, "tag", "-a", "v1", "-m", "v1");
        var tagged = repo.Head;
        repo.Commit(GitRepo.Declaration());

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", $"{repo.Url}@v1");

        Assert.Equal(0, exit);
        var record = JsonDocument.Parse(rig.SourcesText).RootElement.GetProperty("src");
        Assert.Equal("v1", record.GetProperty("ref").GetString());
        Assert.Equal(tagged, record.GetProperty("sha").GetString());
    }

    [Fact]
    public async Task JobAdd_NoTerminalAndNoYes_RefusesWithTheBunTextAndLeavesNothing()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());
        rig.Prompter.Terminal = false;

        var exit = await rig.RunAsync("job", "add", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains("source: src", rig.Stdout);
        Assert.Contains("job add: consent needs a terminal — run this command in a terminal yourself, or give --yes", rig.Stderr);
        Assert.Empty(rig.Prompter.Questions);
        AssertNothingAdded(rig, "src", "bot");
    }

    [Theory]
    [InlineData("n")]
    [InlineData("")]
    [InlineData("maybe")]
    public async Task JobAdd_TerminalThatDoesNotAnswerYes_DeclinesAndLeavesNothing(string answer)
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());
        rig.Prompter.Terminal = true;
        rig.Prompter.Enqueue(answer);

        var exit = await rig.RunAsync("job", "add", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Equal(["Add these jobs? [y/N] "], rig.Prompter.Questions);
        Assert.Contains("job add: declined; nothing was added", rig.Stderr);
        AssertNothingAdded(rig, "src", "bot");
    }

    [Theory]
    [InlineData("y")]
    [InlineData("YES")]
    public async Task JobAdd_TerminalThatAnswersYes_AddsTheJobs(string answer)
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());

        rig.Prompter.Terminal = true;
        rig.Prompter.Enqueue(answer);

        var exit = await rig.RunAsync("job", "add", "--name", "src", repo.Url);

        Assert.Equal(0, exit);
        Assert.Contains("\"src\"", rig.SourcesText);
    }

    [Fact]
    public async Task JobAdd_DeclaredBuild_ShowsTheBuildCommandInTheApprovalTextBeforeItRuns()
    {
        var rig = Rig();
        var files = new Dictionary<string, string>(GitRepo.RunScript) { ["build.sh"] = "#!/bin/sh\ntouch built\n" };
        var repo = Repo(GitRepo.Declaration(extra: ",\"build\":[\"./build.sh\"]"), files);
        var processes = new PhaseProcesses(rig.Processes, rig.Registry);
        rig.Processes = processes;
        rig.Prompter.Terminal = true;
        rig.Prompter.Enqueue("y");
        rig.Prompter.OnQuestion = _ => processes.Events.Add($"prompt with build already run: {processes.Builds.Count > 0}");

        var exit = await rig.RunAsync("job", "add", "--name", "src", repo.Url);

        Assert.Equal(0, exit);
        Assert.Contains($"build: {Path.Combine(CloneDirOf(rig, "src"), "build.sh")}", rig.Stdout);
        Assert.Contains("prompt with build already run: False", processes.Events);
        var build = Assert.Single(processes.Builds);
        Assert.Equal(CloneDirOf(rig, "src"), build.Cwd);
        Assert.Equal(Dg.Core.Process.StdinMode.Inherit, build.Stdin);
        Assert.Equal(Dg.Core.Process.OutputMode.Inherit, build.Stdout);
        Assert.Equal(Dg.Core.Process.OutputMode.Inherit, build.Stderr);
    }

    [Fact]
    public async Task JobAdd_FailedBuild_RefusesWithTheExitCodeAndRemovesTheClone()
    {
        var rig = Rig();
        var files = new Dictionary<string, string>(GitRepo.RunScript) { ["build.sh"] = "#!/bin/sh\nexit 7\n" };
        var repo = Repo(GitRepo.Declaration(extra: ",\"build\":[\"./build.sh\"]"), files);

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains("job add: build failed (exit 7): ./build.sh", rig.Stderr);
        AssertNothingAdded(rig, "src", "bot");
    }

    [Fact]
    public async Task JobAdd_ClonedTreeWithGitmodulesAndAHooksPath_RunsNoHookAndFetchesNoSubmodule()
    {
        var rig = Rig();
        var marker = Path.Combine(rig.Lifecycle.Root, "pwned");
        var files = new Dictionary<string, string>(GitRepo.RunScript)
        {
            [".gitmodules"] = $"[submodule \"s\"]\n\tpath = s\n\turl = file://{rig.Lifecycle.Root}/nowhere\n",
            [".githooks/post-checkout"] = $"#!/bin/sh\ntouch {marker}\n",
        };
        var repo = Repo(GitRepo.Declaration(), files);
        GitRepo.Run(repo.Dir, "config", "core.hooksPath", ".githooks");

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(0, exit);
        Assert.False(File.Exists(marker));
        Assert.False(Directory.Exists(Path.Combine(CloneDirOf(rig, "src"), "s", ".git")));
    }

    [Fact]
    public async Task JobAdd_GlobalHooksPathPointingIntoTheClone_RunsNoHook()
    {
        var rig = Rig();
        var marker = Path.Combine(rig.Lifecycle.Root, "pwned");
        var files = new Dictionary<string, string>(GitRepo.RunScript) { [".githooks/post-checkout"] = $"#!/bin/sh\ntouch {marker}\n" };
        var repo = Repo(GitRepo.Declaration(), files);
        var global = Path.Combine(rig.Lifecycle.Root, "global.gitconfig");
        File.WriteAllText(global, "[core]\n\thooksPath = .githooks\n");
        rig.Lifecycle.Env["GIT_CONFIG_GLOBAL"] = global;

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(0, exit);
        Assert.False(File.Exists(marker));
    }

    [Theory]
    [InlineData("https://user:hunter2@host/o/r.git")]
    [InlineData("https://user%3Ahunter2@host/o/r.git")]
    [InlineData("https://user%3ahunter2@host/o/r.git")]
    [InlineData("user:hunter2@host:o/r.git")]
    public async Task JobAdd_UrlWithAPassword_RefusesBeforeAnyGitRunAndPrintsNoPassword(string url)
    {
        var rig = Rig();
        var processes = new PhaseProcesses(rig.Processes, rig.Registry);
        rig.Processes = processes;

        var exit = await rig.RunAsync("job", "add", "--yes", url);

        Assert.Equal(1, exit);
        Assert.Contains("job add: put no password in the URL — use a git credential helper or an ssh key", rig.Stderr);
        Assert.DoesNotContain("hunter2", rig.Stdout + rig.Stderr);
        Assert.Empty(processes.Git);
    }

    [Theory]
    [InlineData("ext::sh -c id", "job add: the URL scheme \"ext::\" is not allowed")]
    [InlineData("fd::7", "job add: the URL scheme \"fd::\" is not allowed")]
    [InlineData("-oProxyCommand=x", "job add: --name is required")]
    [InlineData("https://host/o/r.git@-bad", "job add: a URL or a ref cannot start with \"-\"")]
    public async Task JobAdd_UnsafeTransportOrOption_RefusesBeforeAnyGitRun(string argument, string expected)
    {
        var rig = Rig();
        var processes = new PhaseProcesses(rig.Processes, rig.Registry);
        rig.Processes = processes;

        string[] argv = argument.StartsWith('-') ? ["job", "add", "--yes", "--", argument] : ["job", "add", "--yes", argument];

        var exit = await rig.RunAsync(argv);

        Assert.Equal(1, exit);
        Assert.Contains(expected, rig.Stderr);
        Assert.Empty(processes.Git);
    }

    [Fact]
    public async Task JobAdd_EveryGitRun_CarriesTheSafeFlagsAndAnEnvironmentThatHoldsNoCredential()
    {
        var rig = Rig();
        rig.Lifecycle.Env["GIT_DIR"] = "/elsewhere";
        var repo = Repo(GitRepo.Declaration());
        var processes = new PhaseProcesses(rig.Processes, rig.Registry);
        rig.Processes = processes;

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(0, exit);
        Assert.NotEmpty(processes.Git);
        Assert.All(
            processes.Git,
            start =>
            {
                Assert.Equal(SourceGitFlags(), start.Arguments.Take(8));
                Assert.False(start.Environment!.ContainsKey("GIT_DIR"));
                Assert.Equal("1", start.Environment["GIT_LFS_SKIP_SMUDGE"]);
                Assert.Equal("0", start.Environment["GIT_TERMINAL_PROMPT"]);
            }
        );
    }

    private static string[] SourceGitFlags() =>
        ["-c", "protocol.ext.allow=never", "-c", "protocol.fd.allow=never", "-c", "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"];

    [Fact]
    public async Task JobAdd_SourceAlreadyAdded_RefusesWithTheBunTextAndNamesTheUrlWithNoUserPart()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());
        Assert.Equal(0, await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url));
        var before = rig.SourcesText;

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: source \"src\" is already added from {repo.Url} — run dg job update bot", rig.Stderr);
        Assert.Equal(before, rig.SourcesText);
    }

    [Fact]
    public async Task JobAdd_CloneFolderThatAlreadyExists_RefusesAndKeepsTheFolder()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());
        Directory.CreateDirectory(CloneDirOf(rig, "src"));

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {CloneDirOf(rig, "src")} already exists — remove it, then run the command again", rig.Stderr);
        Assert.True(Directory.Exists(CloneDirOf(rig, "src")));
    }

    [Fact]
    public async Task JobAdd_TwoSourcesAtTheSameTime_BothLand()
    {
        var first = Rig();
        var second = Rig(first.DgHome);
        var one = Repo(GitRepo.Declaration("one"));
        var two = Repo(GitRepo.Declaration("two"));

        var exits = await Task.WhenAll(
            first.RunAsync("job", "add", "--yes", "--name", "alpha", one.Url),
            second.RunAsync("job", "add", "--yes", "--name", "beta", two.Url)
        );

        Assert.Equal([0, 0], exits);
        var sources = JsonDocument.Parse(first.SourcesText).RootElement;
        Assert.True(sources.TryGetProperty("alpha", out _));
        Assert.True(sources.TryGetProperty("beta", out _));
        var jobs = JsonDocument.Parse(first.ConfigText).RootElement.GetProperty("jobs");
        Assert.True(jobs.TryGetProperty("one", out _));
        Assert.True(jobs.TryGetProperty("two", out _));
    }

    [Theory]
    [InlineData(SourcePhase.Clone, PosixSignal.SIGINT, 130)]
    [InlineData(SourcePhase.Clone, PosixSignal.SIGTERM, 143)]
    [InlineData(SourcePhase.Clone, PosixSignal.SIGHUP, 129)]
    [InlineData(SourcePhase.Build, PosixSignal.SIGINT, 130)]
    [InlineData(SourcePhase.Build, PosixSignal.SIGTERM, 143)]
    [InlineData(SourcePhase.Build, PosixSignal.SIGHUP, 129)]
    [InlineData(SourcePhase.CommitWritten, PosixSignal.SIGINT, 130)]
    [InlineData(SourcePhase.CommitWritten, PosixSignal.SIGTERM, 143)]
    [InlineData(SourcePhase.CommitWritten, PosixSignal.SIGHUP, 129)]
    public async Task JobAdd_SignalDuringAPhase_LeavesNoCloneStateFolderConfigEntryOrSourceRecordAndExitsWithTheSignalCode(SourcePhase phase, PosixSignal signal, int code)
    {
        var rig = Rig();
        var files = new Dictionary<string, string>(GitRepo.RunScript) { ["build.sh"] = "#!/bin/sh\nexit 0\n" };
        var repo = Repo(GitRepo.Declaration(extra: ",\"build\":[\"./build.sh\"]"), files);
        var processes = new PhaseProcesses(rig.Processes, rig.Registry, blockGit: phase == SourcePhase.Clone ? "clone" : null, blockBuild: phase == SourcePhase.Build);
        rig.Processes = processes;
        Task<int> running;
        ExitRequested? requested = null;
        if (phase == SourcePhase.CommitWritten)
        {
            rig.OnPhase = reached =>
            {
                if (reached == SourcePhase.CommitWritten)
                    rig.Signals.RaiseAsync(signal).AsTask().GetAwaiter().GetResult();
            };
            running = rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);
        }
        else
        {
            running = rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);
            await processes.Blocked.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
            requested = await Assert.ThrowsAsync<ExitRequested>(async () => await rig.Signals.RaiseAsync(signal));
        }

        await Record.ExceptionAsync(() => running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken));

        Assert.Equal([code], rig.Exits);
        Assert.Equal(code, requested?.Code ?? code);
        AssertNothingAdded(rig, "src", "bot");
    }

    private static string TwoJobs() =>
        "{\"jobs\":{\"one\":{\"argv\":[\"./bin/run\"],\"continuous\":true},\"two\":{\"argv\":[\"./bin/run\"],\"continuous\":true}}}";

    [Fact]
    public async Task JobAdd_SecondJobStatePathThatIsAFile_RestoresBothFilesRemovesTheFirstStateFolderAndLeavesTheFileUntouched()
    {
        var rig = Rig();
        var repo = Repo(TwoJobs());
        var stateRoot = rig.Lifecycle.Paths.JobStateRoot;
        Directory.CreateDirectory(stateRoot);
        var blocker = Path.Combine(stateRoot, "two");
        File.WriteAllText(blocker, "keep me");
        var config = File.ReadAllBytes(rig.Lifecycle.Paths.DaemonConfigPath);

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains($"job add: {blocker} already exists and is not a folder — remove it, then run the command again", rig.Stderr);
        Assert.DoesNotContain("rollback also failed", rig.Stderr);
        Assert.Equal(config, File.ReadAllBytes(rig.Lifecycle.Paths.DaemonConfigPath));
        Assert.False(File.Exists(rig.Lifecycle.Paths.JobSourcesPath));
        Assert.False(Path.Exists(Path.Combine(stateRoot, "one")));
        Assert.Equal("keep me", File.ReadAllText(blocker));
        Assert.False(Path.Exists(CloneDirOf(rig, "src")));
    }

    [Fact]
    public async Task JobAdd_SecondJobStatePathThatIsAFile_KeepsAFirstStateFolderThatExistedBefore()
    {
        var rig = Rig();
        var repo = Repo(TwoJobs());
        var stateRoot = rig.Lifecycle.Paths.JobStateRoot;
        var kept = Directory.CreateDirectory(Path.Combine(stateRoot, "one")).FullName;
        File.WriteAllText(Path.Combine(kept, "data"), "old");
        File.WriteAllText(Path.Combine(stateRoot, "two"), "keep me");

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains("already exists and is not a folder", rig.Stderr);
        Assert.Equal("old", File.ReadAllText(Path.Combine(kept, "data")));
        Assert.False(File.Exists(rig.Lifecycle.Paths.JobSourcesPath));
        Assert.DoesNotContain("\"one\"", rig.ConfigText);
    }

    [Fact]
    public async Task JobAdd_SecondSignalWhileTheFirstUndoes_ChangesNothing()
    {
        var rig = Rig();
        rig.ThrowOnExit = false;
        var repo = Repo(GitRepo.Declaration());
        var processes = new PhaseProcesses(rig.Processes, rig.Registry, blockGit: "clone");
        rig.Processes = processes;
        var running = rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);
        await processes.Blocked.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        await rig.Signals.RaiseAsync(PosixSignal.SIGINT);
        await rig.Signals.RaiseAsync(PosixSignal.SIGTERM);
        await running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal([130], rig.Exits);
        AssertNothingAdded(rig, "src", "bot");
    }

    [Fact]
    public async Task JobAdd_FailedRollback_PrintsTheRollbackFailureTextAndKeepsTheClone()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration());
        rig.OnPhase = phase =>
        {
            if (phase != SourcePhase.CommitWritten)
                return;
            File.Delete(rig.Lifecycle.Paths.JobSourcesPath);
            Directory.CreateDirectory(rig.Lifecycle.Paths.JobSourcesPath);
            File.WriteAllText(Path.Combine(rig.Lifecycle.Paths.JobSourcesPath, "keep"), "x");
            throw new InvalidOperationException("injected write failure");
        };

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains("injected write failure; the rollback also failed: ", rig.Stderr);
        Assert.Contains($" — check {rig.Lifecycle.Paths.DaemonConfigPath} and {rig.Lifecycle.Paths.JobSourcesPath}; the clone stays at {CloneDirOf(rig, "src")}", rig.Stderr);
        Assert.True(Directory.Exists(CloneDirOf(rig, "src")));
    }

    [Fact]
    public async Task JobAdd_SignalWhoseRollbackFails_PrintsTheRollbackFailureLineOnceAndExitsWithTheSignalCode()
    {
        var rig = Rig();
        Assert.SkipWhen(Environment.UserName == "root", "root ignores the folder mode");
        rig.ThrowOnExit = false;
        var files = new Dictionary<string, string>(GitRepo.RunScript) { ["build.sh"] = "#!/bin/sh\nexit 0\n" };
        var repo = Repo(GitRepo.Declaration(extra: ",\"build\":[\"./build.sh\"]"), files);
        var processes = new PhaseProcesses(rig.Processes, rig.Registry, blockBuild: true);
        rig.Processes = processes;
        var jobsDir = rig.Lifecycle.Paths.JobsDir;
        var running = rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);
        await processes.Blocked.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        File.SetUnixFileMode(jobsDir, UnixFileMode.UserRead | UnixFileMode.UserExecute);
        try
        {
            await rig.Signals.RaiseAsync(PosixSignal.SIGINT);
            await rig.Signals.RaiseAsync(PosixSignal.SIGTERM);
            await Record.ExceptionAsync(() => running.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken));
        }
        finally
        {
            File.SetUnixFileMode(jobsDir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }

        Assert.Equal([130], rig.Exits);
        var line = Assert.Single(rig.Stderr.Split('\n'), text => text.Contains("the rollback also failed", StringComparison.Ordinal));
        Assert.StartsWith("job add: interrupted; the rollback also failed: ", line);
        Assert.EndsWith($" — check {rig.Lifecycle.Paths.DaemonConfigPath} and {rig.Lifecycle.Paths.JobSourcesPath}; the clone stays at {CloneDirOf(rig, "src")}", line);
        Assert.True(Directory.Exists(CloneDirOf(rig, "src")));
    }

    [Fact]
    public async Task JobAdd_SourceWithAnInvalidPackageBlock_RefusesAndRemovesTheClone()
    {
        var rig = Rig();
        var repo = Repo("{\"jobs\":{}}");

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.False(Path.Exists(CloneDirOf(rig, "src")));
    }

    [Fact]
    public async Task JobAdd_PackageJsonThatIsASymlinkInTheTree_RefusesAsNotARegularFile()
    {
        var rig = Rig();
        var repo = Own(GitRepo.CreateWithPackageSymlink());

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains("job add: package.json is not a regular file", rig.Stderr);
        AssertNothingAdded(rig, "src", "bot");
    }

    [Fact]
    public async Task JobAdd_PackageJsonOver256KiB_RefusesWithTheBunText()
    {
        var rig = Rig();
        var repo = Repo(GitRepo.Declaration(extra: $",\"pad\":\"{new string('x', 256 * 1024)}\""));

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);

        Assert.Equal(1, exit);
        Assert.Contains("job add: package.json is larger than 256 KiB", rig.Stderr);
        AssertNothingAdded(rig, "src", "bot");
    }

    [Fact]
    public async Task JobAdd_GitStderrThatHoldsAUrlWithAPassword_PrintsItThroughDisplayUrl()
    {
        var rig = Rig();
        rig.Processes = new ScriptedClone("fatal: unable to access 'https://user:hunter2@host/o/r.git/': nope");
        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", "https://user@host/o/r.git");

        Assert.Equal(1, exit);
        Assert.DoesNotContain("hunter2", rig.Stdout + rig.Stderr);
        AssertNothingAdded(rig, "src", "bot");
    }

    private sealed class ScriptedClone(string stderr) : Dg.Daemon.Jobs.ISourceProcesses
    {
        public ValueTask<Dg.Daemon.Jobs.GitResult> RunGitAsync(Dg.Core.Process.ProcessStart start, CancellationToken ct) =>
            ValueTask.FromResult(new Dg.Daemon.Jobs.GitResult(128, "", stderr));

        public ValueTask<int> RunBuildAsync(Dg.Core.Process.ProcessStart start, CancellationToken ct) => ValueTask.FromResult(0);
    }

    [Fact]
    public async Task JobAdd_GitCloneFailure_PrintsTheJobAddPrefixedLineWithTheFirstStderrLine()
    {
        var rig = Rig();
        rig.Processes = new ScriptedClone("\n  fatal: repository not found  \nsecond line");

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", "https://host/o/r.git");

        Assert.Equal(1, exit);
        Assert.Contains("job add: git clone failed: fatal: repository not found", rig.Stderr);
        Assert.DoesNotContain("second line", rig.Stderr);
    }

    private static void RaiseWhenWritten(SourceRig rig, string prefix, PosixSignal signal, Action? before = null) =>
        rig.Lifecycle.OnStdout = text =>
        {
            if (!text.StartsWith(prefix, StringComparison.Ordinal))
                return;
            before?.Invoke();
            rig.Signals.RaiseAsync(signal).AsTask().GetAwaiter().GetResult();
        };

    [Fact]
    public void CommitToDisk_ThenUndoRun_ReportsNoFailureAndKeepsTheCommittedConfigSourcesAndStateFolder()
    {
        var rig = Rig();
        var host = rig.Host;
        var sha = new string('a', 40);
        var record = new GitSourceRecord("https://example.invalid/r.git", null, sha, ["bot"], "hash", JobFixtures.Parse("{}"), new SourcePin("commit", sha), null, SourceMarks.None);
        var jobs = ImmutableArray.Create(new DeclaredJob("bot", JobFixtures.Parse("""{"argv":["./bin/run"],"continuous":true}""")));
        var undo = new UndoList();
        var original = rig.ConfigText;

        SourceKit.CommitToDisk(host, "src", record, jobs, undo);
        var config = File.ReadAllBytes(rig.Lifecycle.Paths.DaemonConfigPath);
        var sources = File.ReadAllBytes(rig.Lifecycle.Paths.JobSourcesPath);
        var failures = undo.Run();

        Assert.NotEqual(original, Encoding.UTF8.GetString(config));
        Assert.Empty(failures);
        Assert.Equal(config, File.ReadAllBytes(rig.Lifecycle.Paths.DaemonConfigPath));
        Assert.Equal(sources, File.ReadAllBytes(rig.Lifecycle.Paths.JobSourcesPath));
        Assert.True(Directory.Exists(Path.Combine(rig.Lifecycle.Paths.JobStateRoot, "bot")));
    }

    [Fact]
    public async Task JobAdd_SignalWhenTheAddedLineIsWritten_ExitsWithTheSignalCodeAndKeepsTheConfigEntryTheSourceRecordAndTheClone()
    {
        var rig = Rig();
        rig.ThrowOnExit = false;
        var repo = Repo(GitRepo.Declaration());
        RaiseWhenWritten(rig, "added jobs from", PosixSignal.SIGINT);

        var exit = await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url).WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.Equal([130], rig.Exits);
        Assert.Contains("\"bot\"", rig.ConfigText);
        Assert.Equal(repo.Head, JsonDocument.Parse(rig.SourcesText).RootElement.GetProperty("src").GetProperty("sha").GetString());
        Assert.True(Directory.Exists(CloneDirOf(rig, "src")));
        Assert.True(Directory.Exists(Path.Combine(rig.Lifecycle.Paths.JobStateRoot, "bot")));
        Assert.DoesNotContain("rollback also failed", rig.Stderr);
    }

    [Fact]
    public async Task JobAdd_SignalAtTheCommitWrittenPhase_RestoresTheConfigBytesAndLeavesNoSourceRecordCloneOrStateFolder()
    {
        var rig = Rig();
        rig.ThrowOnExit = false;
        var repo = Repo(GitRepo.Declaration());
        var config = File.ReadAllBytes(rig.Lifecycle.Paths.DaemonConfigPath);
        rig.OnPhase = phase =>
        {
            if (phase == SourcePhase.CommitWritten)
                rig.Signals.RaiseAsync(PosixSignal.SIGTERM).AsTask().GetAwaiter().GetResult();
        };

        await Record.ExceptionAsync(() => rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url).WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken));

        Assert.Equal([143], rig.Exits);
        Assert.Equal(config, File.ReadAllBytes(rig.Lifecycle.Paths.DaemonConfigPath));
        Assert.False(File.Exists(rig.Lifecycle.Paths.JobSourcesPath));
        AssertNothingAdded(rig, "src", "bot");
    }

    [Fact]
    public async Task JobAdd_AnotherCommandWritesTheConfigAfterTheCommitAndALateSignalArrives_TheOtherWriteSurvives()
    {
        var rig = Rig();
        rig.ThrowOnExit = false;
        var repo = Repo(GitRepo.Declaration());
        RaiseWhenWritten(
            rig,
            "added jobs from",
            PosixSignal.SIGHUP,
            () =>
            {
                var config = JsonNode.Parse(rig.ConfigText)!.AsObject();
                config["jobs"]!.AsObject()["intruder"] = JsonNode.Parse("""{"continuous":true,"argv":["/bin/true"],"cwd":"/"}""");
                File.WriteAllText(rig.Lifecycle.Paths.DaemonConfigPath, config.ToJsonString());
            }
        );

        await rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url).WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal([129], rig.Exits);
        Assert.Contains("\"intruder\"", rig.ConfigText);
        Assert.Contains("\"bot\"", rig.ConfigText);
        Assert.True(JsonDocument.Parse(rig.SourcesText).RootElement.TryGetProperty("src", out _));
    }

    [Fact]
    public async Task JobAdd_SecondAddOfTheSameSourceWhileTheFirstClones_StopsWithAlreadyExistsAndDeletesNothingOfTheFirst()
    {
        var first = Rig();
        var second = Rig(first.DgHome);
        var repo = Repo(GitRepo.Declaration());
        var gate = new CloneGateProcesses(first.Processes);
        first.Processes = gate;
        var firstRun = first.RunAsync("job", "add", "--yes", "--name", "src", repo.Url);
        await gate.Reached.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);
        var cloneDir = CloneDirOf(first, "src");

        var secondExit = await second.RunAsync("job", "add", "--yes", "--name", "src", repo.Url).WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(1, secondExit);
        Assert.Contains($"job add: {cloneDir} already exists — remove it, then run the command again", second.Stderr);
        Assert.True(Directory.Exists(cloneDir));
        Assert.Equal(1, gate.Clones);
        gate.Open();
        var firstExit = await firstRun.WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(0, firstExit);
        Assert.True(File.Exists(Path.Combine(cloneDir, "package.json")));
        Assert.True(JsonDocument.Parse(first.SourcesText).RootElement.TryGetProperty("src", out _));
    }
}
