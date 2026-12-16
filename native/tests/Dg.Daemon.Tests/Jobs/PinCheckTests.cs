using System.Diagnostics;
using System.Text;
using Dg.Core.Process;
using Dg.Daemon.Errors;
using Dg.Daemon.Jobs;

namespace Dg.Daemon.Tests.Jobs;

public sealed class PinCheckTests : IDisposable
{
    private const string Clone = "/jobs/demo";
    private const string Commit = "0123456789012345678901234567890123456789";
    private const string Tree = "abcdefabcdefabcdefabcdefabcdefabcdefabcd";

    private readonly string _dir = Directory.CreateTempSubdirectory("dg-pin-check-").FullName;

    public void Dispose()
    {
        foreach (var file in Directory.EnumerateFiles(_dir, "*", SearchOption.AllDirectories))
            File.SetAttributes(file, FileAttributes.Normal);
        Directory.Delete(_dir, recursive: true);
    }

    private static GitOut Ok(string stdout = "") => new(0, stdout);

    private static HeadState Head(string sha = Commit, string tree = Tree, string[]? dirty = null, string[]? hidden = null, bool excludes = false) =>
        new(sha, tree, [.. dirty ?? []], [.. hidden ?? []], excludes);

    private static string Failure(Action action) => Assert.Throws<DaemonCliException>(action).Message;

    private static string GitReport(string clone)
    {
        var report = new StringBuilder();
        string[][] runs = [["rev-parse", "HEAD", "HEAD^{tree}"], ["status", "--porcelain", "--untracked-files=all"], ["ls-files", "-v"]];
        foreach (var args in runs)
        {
            var result = ProcessLauncher.Capture(
                new ProcessStart("git", ["-c", "core.fsmonitor=false", "-c", "core.excludesFile=/dev/null", .. args]) { Cwd = clone, Stdin = StdinMode.Null },
                TimeSpan.FromSeconds(30)
            );
            report.Append(
                $"git {string.Join(' ', args)}: status {result.Status}, timed out {result.TimedOut}, stdout [{Encoding.UTF8.GetString(result.Stdout.Span)}], stderr [{Encoding.UTF8.GetString(result.Stderr.Span)}]\n"
            );
        }
        return report.ToString();
    }

    public static TheoryData<string> JudgeRows => JobFixtures.Names("manifest", "judge");

    [Theory]
    [MemberData(nameof(JudgeRows))]
    public void Judge_FixtureRow_GivesTheBunErrorOrPasses(string rowName)
    {
        var row = JobFixtures.Row("manifest", rowName);
        var plan = new PinPlan(row.Text("clone"), row.Text("commit"), row.TextOrNull("tree"));
        var head = new HeadState(
            row.Text("sha"),
            row.Text("headTree"),
            [.. row.List("dirty").Select(item => item.AsString())],
            [.. row.List("hidden").Select(item => item.AsString())],
            row.Flag("excludes")
        );

        var error = Record.Exception(() => PinCheck.Judge(row.Text("job"), plan, head));

        if (row.TextOrNull("expect") is { } expected)
            Assert.Equal(expected, Assert.IsType<DaemonCliException>(error).Message);
        else
            Assert.Null(error);
    }

    [Fact]
    public void Judge_HeadAtThePinnedCommitAndTree_Passes()
    {
        PinCheck.Judge("demo", new PinPlan(Clone, Commit, Tree), Head());
    }

    [Fact]
    public void Judge_CommitMismatch_GivesTheBunText()
    {
        var other = new string('f', 40);

        Assert.Equal(
            $"dg job: the clone of \"demo\" is at {other}, which is not the pinned commit {Commit}. Next: run dg job update demo, or dg job remove demo and add it again.",
            Failure(() => PinCheck.Judge("demo", new PinPlan(Clone, Commit, Tree), Head(sha: other)))
        );
    }

    [Fact]
    public void Judge_TreeMismatch_GivesTheBunText()
    {
        var other = new string('e', 40);

        Assert.Equal(
            $"dg job: the tree of \"demo\" is {other}, not the recorded tree {Tree}. Next: run dg job remove demo, then dg job add it again.",
            Failure(() => PinCheck.Judge("demo", new PinPlan(Clone, Commit, Tree), Head(tree: other)))
        );
    }

    [Fact]
    public void Judge_HiddenFiles_ListAtMostThree()
    {
        Assert.Equal(
            "dg job: the clone of \"demo\" hides tracked files from git with assume-unchanged or skip-worktree (a, b, c). Next: run dg job remove demo, then dg job add it again.",
            Failure(() => PinCheck.Judge("demo", new PinPlan(Clone, Commit, null), Head(hidden: ["a", "b", "c", "d"])))
        );
    }

    [Fact]
    public void Judge_LocalExcludes_GivesTheBunText()
    {
        Assert.Equal(
            "dg job: the clone of \"demo\" has local ignore rules in .git/info/exclude. Next: run dg job remove demo, then dg job add it again.",
            Failure(() => PinCheck.Judge("demo", new PinPlan(Clone, Commit, null), Head(excludes: true)))
        );
    }

    [Fact]
    public void Judge_DirtyLines_ShowThePathsWithoutTheStatusColumns()
    {
        Assert.Equal(
            "dg job: the clone of \"demo\" has uncommitted changes (x.ts, y.ts). Next: run dg job remove demo, then dg job add it again.",
            Failure(() => PinCheck.Judge("demo", new PinPlan(Clone, Commit, null), Head(dirty: [" M x.ts", "?? y.ts"])))
        );
    }

    [Fact]
    public void ParseHead_CleanOutputs_GivesTheShaTreeAndLists()
    {
        var head = PinCheck.ParseHead(Ok($"{Commit}\n{Tree}\n"), Ok(" M a.ts\n\n?? b.ts\n"), Ok("H keep\nh hidden.ts\nS skipped.ts\n"), Clone, "demo", excludes: false);

        Assert.Equal((Commit, Tree), (head.Sha, head.Tree));
        Assert.Equal([" M a.ts", "?? b.ts"], head.Dirty);
        Assert.Equal(["hidden.ts", "skipped.ts"], head.Hidden);
    }

    [Theory]
    [InlineData(1, "0123456789012345678901234567890123456789\nabcdefabcdefabcdefabcdefabcdefabcdefabcd\n", 0, 0)]
    [InlineData(0, "0123456789012345678901234567890123456789\nabcdefabcdefabcdefabcdefabcdefabcdefabcd\n", 1, 0)]
    [InlineData(0, "0123456789012345678901234567890123456789\nabcdefabcdefabcdefabcdefabcdefabcdefabcd\n", 0, 1)]
    [InlineData(0, "0123456789012345678901234567890123456789\n", 0, 0)]
    [InlineData(0, "", 0, 0)]
    public void ParseHead_FailedReadOrShortHead_GivesTheCannotReadText(int headCode, string headOut, int statusCode, int indexCode)
    {
        var message = Failure(() => PinCheck.ParseHead(new GitOut(headCode, headOut), new GitOut(statusCode, ""), new GitOut(indexCode, ""), Clone, "demo", excludes: false));

        Assert.Equal(
            $"dg job: cannot read the git clone of \"demo\" at {Clone}. Next: run dg job remove demo, then dg job add it again.",
            message
        );
    }

    private static string Git(string cwd, params string[] arguments)
    {
        var start = new ProcessStartInfo("git") { WorkingDirectory = cwd, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var argument in new[] { "-c", "user.name=t", "-c", "user.email=t@example.org", "-c", "commit.gpgsign=false" }.Concat(arguments))
            start.ArgumentList.Add(argument);
        start.Environment["HOME"] = cwd;
        start.Environment["GIT_CONFIG_NOSYSTEM"] = "1";
        using var process = Process.Start(start)!;
        var output = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        return output.Trim();
    }

    private static string GitRecord(string sha, string pin) =>
        "{\"demo\":{\"kind\":\"git\",\"url\":\"https://example.org/d.git\",\"ref\":null,\"sha\":\"" + sha
        + "\",\"jobs\":[\"demo\"],\"declarationHash\":\"h\",\"credentials\":{},\"pin\":" + pin + "}}";

    private (SourcePaths Paths, string Clone, string Sha) Prepare(bool commitFile = true)
    {
        var paths = new SourcePaths(Path.Combine(_dir, "jobs"), Path.Combine(_dir, "jobs", "sources.json"));
        var clone = Path.Combine(paths.JobsDir, "demo");
        Directory.CreateDirectory(clone);
        Git(clone, "init", "-q");
        File.WriteAllText(Path.Combine(clone, "a.txt"), "a");
        Git(clone, "add", "a.txt");
        if (commitFile)
            Git(clone, "commit", "-q", "-m", "one");
        var sha = Git(clone, "rev-parse", "HEAD");
        File.WriteAllText(
            paths.SourcesPath,
            GitRecord(sha, "{\"kind\":\"commit\",\"value\":\"" + sha + "\"}")
        );
        return (paths, clone, sha);
    }

    [Fact]
    public void AssertJobPinned_CleanClone_Passes()
    {
        var (paths, clone, _) = Prepare();

        var error = Record.Exception(() => PinCheck.AssertJobPinned("demo", paths, environment: null));

        if (error is not null)
            Assert.Fail($"{error}\n{GitReport(clone)}");
    }

    [Fact]
    public void AssertJobPinned_UntrackedFile_GivesTheUncommittedChangesText()
    {
        var (paths, clone, _) = Prepare();
        File.WriteAllText(Path.Combine(clone, "extra.txt"), "x");

        const string expected = "dg job: the clone of \"demo\" has uncommitted changes (extra.txt). Next: run dg job remove demo, then dg job add it again.";

        var error = Record.Exception(() => PinCheck.AssertJobPinned("demo", paths, environment: null));

        if (error is not DaemonCliException { Message: expected })
            Assert.Fail($"{error?.Message ?? "no exception"}\n{GitReport(clone)}");
    }

    [Fact]
    public void AssertJobPinned_JobWithoutAGitRecord_PassesWithoutRunningGit()
    {
        var paths = new SourcePaths(Path.Combine(_dir, "jobs"), Path.Combine(_dir, "jobs", "sources.json"));

        PinCheck.AssertJobPinned("demo", paths, environment: new Dictionary<string, string?> { ["PATH"] = _dir });
    }

    [Fact]
    public void AssertJobPinned_GitMissingFromPath_GivesTheCannotReadText()
    {
        var (paths, clone, _) = Prepare();
        var empty = Directory.CreateDirectory(Path.Combine(_dir, "empty")).FullName;

        var message = Failure(() => PinCheck.AssertJobPinned("demo", paths, environment: new Dictionary<string, string?> { ["PATH"] = empty }));

        Assert.Equal($"dg job: cannot read the git clone of \"demo\" at {clone}. Next: run dg job remove demo, then dg job add it again.", message);
    }

    [Fact]
    public void AssertJobPinned_Sha256Pin_IsRefused()
    {
        var paths = new SourcePaths(Path.Combine(_dir, "jobs"), Path.Combine(_dir, "jobs", "sources.json"));
        Directory.CreateDirectory(paths.JobsDir);
        File.WriteAllText(
            paths.SourcesPath,
            GitRecord(Commit, "{\"kind\":\"sha256\",\"value\":\"ab\"}")
        );

        Assert.Equal(
            "dg job: \"demo\" has a sha256 pin, and a job plugin pins a full commit SHA. Next: run dg job remove demo, then dg job add it again.",
            Failure(() => PinCheck.AssertJobPinned("demo", paths, environment: null))
        );
    }
}
