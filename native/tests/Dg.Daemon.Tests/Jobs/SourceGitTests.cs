using Dg.Core.Process;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Jobs;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
[Collection(WorkingDirectoryCollection.Name)]
public sealed class SourceGitTests : IDisposable
{
    private const string Sha = "0123456789abcdef0123456789abcdef01234567";
    private const string Tree = "89abcdef0123456789abcdef0123456789abcdef";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-source-git-").FullName;

    public void Dispose() => Directory.Delete(_root, recursive: true);

    private sealed class ScriptedProcesses(Func<ProcessStart, GitResult> reply) : ISourceProcesses
    {
        public List<ProcessStart> Git { get; } = [];

        public List<ProcessStart> Builds { get; } = [];

        public ValueTask<GitResult> RunGitAsync(ProcessStart start, CancellationToken ct)
        {
            Git.Add(start);
            return ValueTask.FromResult(reply(start));
        }

        public ValueTask<int> RunBuildAsync(ProcessStart start, CancellationToken ct)
        {
            Builds.Add(start);
            return ValueTask.FromResult(0);
        }
    }

    private string FakeGitDirectory()
    {
        var bin = Directory.CreateDirectory(Path.Combine(_root, "bin")).FullName;
        var git = Path.Combine(bin, "git");
        File.WriteAllText(git, "#!/bin/sh\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(git, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        return bin;
    }

    private GitContext ContextOf(ScriptedProcesses processes, bool terminal, Dictionary<string, string?>? extra = null)
    {
        var env = new Dictionary<string, string?>(StringComparer.Ordinal) { ["PATH"] = FakeGitDirectory(), ["HOME"] = _root };
        foreach (var (key, value) in extra ?? [])
            env[key] = value;
        return new GitContext(processes, env, terminal);
    }

    private static string[] Args(ProcessStart start) => [.. start.Arguments.Skip(SourceGit.Safe.Length + SourceGit.Hardened.Length)];

    [Fact]
    public void Safe_Flags_DisableTheExtAndFdTransports() =>
        Assert.Equal(["-c", "protocol.ext.allow=never", "-c", "protocol.fd.allow=never"], SourceGit.Safe.ToArray());

    [Fact]
    public void Hardened_HooksPath_PointsAtTheNullDeviceOfThisPlatform() =>
        Assert.Equal(["-c", OperatingSystem.IsWindows() ? "core.hooksPath=\\\\.\\nul" : "core.hooksPath=/dev/null", "-c", "core.fsmonitor=false"], SourceGit.Hardened.ToArray());

    [Fact]
    public async Task RunAsync_AnyVerb_StartsWithTheSafeThenTheHardenedFlagsAndHoldsHooksPathOnce()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));

        await SourceGit.RunAsync(ContextOf(processes, terminal: false), ["clone", "--", "u", "d"], null, TestContext.Current.CancellationToken);

        var arguments = processes.Git.Single().Arguments;
        Assert.Equal([.. SourceGit.Safe, .. SourceGit.Hardened], arguments.Take(SourceGit.Safe.Length + SourceGit.Hardened.Length));
        Assert.Single(arguments, argument => argument.StartsWith("core.hooksPath=", StringComparison.Ordinal));
    }

    public static TheoryData<string> LocalEnvNames =>
    [
        "GIT_ALTERNATE_OBJECT_DIRECTORIES", "GIT_CONFIG", "GIT_CONFIG_PARAMETERS", "GIT_CONFIG_COUNT", "GIT_OBJECT_DIRECTORY", "GIT_DIR",
        "GIT_WORK_TREE", "GIT_IMPLICIT_WORK_TREE", "GIT_GRAFT_FILE", "GIT_INDEX_FILE", "GIT_NO_REPLACE_OBJECTS", "GIT_REPLACE_REF_BASE",
        "GIT_PREFIX", "GIT_SHALLOW_FILE", "GIT_COMMON_DIR", "GIT_NAMESPACE", "GIT_INTERNAL_SUPER_PREFIX",
    ];

    [Theory]
    [MemberData(nameof(LocalEnvNames))]
    public async Task RunAsync_RepositoryLocalVariable_NeverReachesTheChild(string name)
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));
        var context = ContextOf(processes, terminal: false, new() { [name] = "/elsewhere", ["KEEP_ME"] = "1" });

        await SourceGit.RunAsync(context, ["status"], _root, TestContext.Current.CancellationToken);

        var env = processes.Git.Single().Environment!;
        Assert.False(env.ContainsKey(name));
        Assert.Equal("1", env["KEEP_ME"]);
    }

    [Fact]
    public async Task RunAsync_NoTerminal_PassesAFullReplacementEnvironmentThatNeverPrompts()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));

        await SourceGit.RunAsync(ContextOf(processes, terminal: false), ["status"], _root, TestContext.Current.CancellationToken);

        var start = processes.Git.Single();
        Assert.Equal("1", start.Environment!["GIT_LFS_SKIP_SMUDGE"]);
        Assert.Equal("0", start.Environment["GIT_TERMINAL_PROMPT"]);
        Assert.Equal("ssh -o BatchMode=yes", start.Environment["GIT_SSH_COMMAND"]);
        Assert.Equal(StdinMode.Null, start.Stdin);
        Assert.Equal(_root, start.Cwd);
        Assert.Equal([.. SourceGit.Safe, .. SourceGit.Hardened, "status"], start.Arguments.ToArray());
        Assert.Equal(OutputMode.Pipe, start.Stdout);
        Assert.Equal(OutputMode.Pipe, start.Stderr);
    }

    [Fact]
    public async Task RunAsync_NoTerminalAndAnSshCommandAlreadySet_KeepsTheSshCommand()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));
        var context = ContextOf(processes, terminal: false, new() { ["GIT_SSH_COMMAND"] = "ssh -i key" });

        await SourceGit.RunAsync(context, ["status"], null, TestContext.Current.CancellationToken);

        Assert.Equal("ssh -i key", processes.Git.Single().Environment!["GIT_SSH_COMMAND"]);
    }

    [Fact]
    public async Task RunAsync_Terminal_InheritsStdinAndLeavesPromptingOn()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));

        await SourceGit.RunAsync(ContextOf(processes, terminal: true), ["status"], null, TestContext.Current.CancellationToken);

        var start = processes.Git.Single();
        Assert.Equal(StdinMode.Inherit, start.Stdin);
        Assert.False(start.Environment!.ContainsKey("GIT_TERMINAL_PROMPT"));
        Assert.False(start.Environment.ContainsKey("GIT_SSH_COMMAND"));
        Assert.Equal("1", start.Environment["GIT_LFS_SKIP_SMUDGE"]);
    }

    [Fact]
    public async Task RunAsync_GitOnPath_StartsTheProgramThatExecutableLookupResolved()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));
        var context = ContextOf(processes, terminal: false);

        await SourceGit.RunAsync(context, ["status"], null, TestContext.Current.CancellationToken);

        Assert.Equal(Path.Combine(context.Env["PATH"]!, "git"), processes.Git.Single().Program);
    }

    [Fact]
    public async Task RunAsync_GitOnlyInTheWorkingFolder_RefusesAndStartsNothing()
    {
        var planted = Path.Combine(_root, "git");
        File.WriteAllText(planted, "#!/bin/sh\n");
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(planted, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));
        var context = new GitContext(processes, new Dictionary<string, string?> { ["PATH"] = Path.Combine(_root, "empty") }, false);
        var previous = Environment.CurrentDirectory;
        Environment.CurrentDirectory = _root;
        try
        {
            var failure = await Assert.ThrowsAsync<DaemonCliException>(async () => await SourceGit.RunAsync(context, ["status"], _root, TestContext.Current.CancellationToken));

            Assert.Equal("job add: git is not installed", failure.Message);
            Assert.Empty(processes.Git);
        }
        finally
        {
            Environment.CurrentDirectory = previous;
        }
    }

    [Fact]
    public async Task FindRefAsync_FullShaRef_ChecksThatTheCommitExistsAndGivesTheRefBack()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "", ""));

        var found = await SourceGit.FindRefAsync(ContextOf(processes, false), _root, Sha, TestContext.Current.CancellationToken);

        Assert.Equal(Sha, found);
        Assert.Equal(["cat-file", "-e", $"{Sha}^{{commit}}"], Args(processes.Git.Single()));
    }

    [Fact]
    public async Task FindRefAsync_FullShaThatIsNotACommit_GivesNull()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(128, "", "fatal"));

        Assert.Null(await SourceGit.FindRefAsync(ContextOf(processes, false), _root, Sha, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task FindRefAsync_NoRef_VerifiesTheOriginHeadWithEndOfOptions()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, Sha + "\n", ""));

        var found = await SourceGit.FindRefAsync(ContextOf(processes, false), _root, null, TestContext.Current.CancellationToken);

        Assert.Equal(Sha, found);
        Assert.Equal(["rev-parse", "--verify", "--end-of-options", "refs/remotes/origin/HEAD^{commit}"], Args(processes.Git.Single()));
    }

    [Fact]
    public async Task FindRefAsync_NamedRef_TriesTheTagThenTheRemoteBranch()
    {
        var processes = new ScriptedProcesses(start => Args(start)[3].StartsWith("refs/tags/", StringComparison.Ordinal) ? new GitResult(1, "", "") : new GitResult(0, Sha, ""));

        var found = await SourceGit.FindRefAsync(ContextOf(processes, false), _root, "main", TestContext.Current.CancellationToken);

        Assert.Equal(Sha, found);
        Assert.Equal(["refs/tags/main^{commit}", "refs/remotes/origin/main^{commit}"], processes.Git.Select(start => Args(start)[3]));
    }

    [Fact]
    public async Task FindRefAsync_ExitZeroWithTextThatIsNotAFullSha_GivesNull()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "abc", ""));

        Assert.Null(await SourceGit.FindRefAsync(ContextOf(processes, false), _root, null, TestContext.Current.CancellationToken));
    }

    [Fact]
    public async Task ResolveRefAsync_RefThatDoesNotResolve_NamesTheRefAndTheUrlWithNoPassword()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(1, "", ""));

        var failure = await Assert.ThrowsAsync<DaemonCliException>(async () =>
            await SourceGit.ResolveRefAsync(ContextOf(processes, false), _root, "v9", "https://user:hunter2@host/o/r.git", TestContext.Current.CancellationToken)
        );

        Assert.Equal("job add: ref \"v9\" does not resolve in https://host/o/r.git", failure.Message);
    }

    [Fact]
    public async Task ResolveRefAsync_NoRefThatDoesNotResolve_NamesHead()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(1, "", ""));

        var failure = await Assert.ThrowsAsync<DaemonCliException>(async () =>
            await SourceGit.ResolveRefAsync(ContextOf(processes, false), _root, null, "https://host/r", TestContext.Current.CancellationToken)
        );

        Assert.Equal("job add: ref \"HEAD\" does not resolve in https://host/r", failure.Message);
    }

    [Fact]
    public async Task TreeOfAsync_GitAnswer_GivesTheTrimmedTreeId()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, Tree + "\n", ""));

        Assert.Equal(Tree, await SourceGit.TreeOfAsync(ContextOf(processes, false), _root, TestContext.Current.CancellationToken));
        Assert.Equal(["rev-parse", "HEAD^{tree}"], Args(processes.Git.Single()));
    }

    [Fact]
    public async Task TreeOfAsync_AnswerThatIsNotATreeId_RefusesWithTheBunText()
    {
        var processes = new ScriptedProcesses(_ => new GitResult(0, "nope", ""));

        var failure = await Assert.ThrowsAsync<DaemonCliException>(async () => await SourceGit.TreeOfAsync(ContextOf(processes, false), _root, TestContext.Current.CancellationToken));

        Assert.Equal("job add: git did not give a tree id", failure.Message);
    }

    [Theory]
    [InlineData("\n\n  first line \nsecond", "first line")]
    [InlineData("only", "only")]
    [InlineData("", "no output")]
    [InlineData("  \n \n", "no output")]
    public void FirstLine_GitText_GivesTheFirstNonBlankTrimmedLine(string text, string expected) =>
        Assert.Equal(expected, SourceGit.FirstLine(text));

    [Fact]
    public void GitContext_ToString_PrintsNoEnvironmentValue()
    {
        var context = new GitContext(new ScriptedProcesses(_ => new GitResult(0, "", "")), new Dictionary<string, string?> { ["API_TOKEN"] = "hunter2-token" }, false);

        Assert.DoesNotContain("hunter2-token", context.ToString());
    }

    [Fact]
    public void GitResult_ToString_PrintsNeitherTheUrlNorItsPasswordAndKeepsTheExitCode()
    {
        const string url = "https://user:secret@host/r.git";
        var result = new GitResult(0, url, $"fatal: {url}");

        var text = result.ToString();

        Assert.DoesNotContain("secret", text);
        Assert.DoesNotContain(url, text);
        Assert.DoesNotContain("host/r.git", text);
        Assert.Contains("0", text);
    }

    [Fact]
    public void GitResult_ToStringOfAFailedRunWhoseStderrHoldsAPassword_PrintsNoStderrAndKeepsTheExitCode()
    {
        var result = new GitResult(128, "", "remote: Invalid password hunter2-pass for user bot");

        var text = result.ToString();

        Assert.DoesNotContain("hunter2-pass", text);
        Assert.DoesNotContain("Invalid password", text);
        Assert.Contains("128", text);
    }
}
