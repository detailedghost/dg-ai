using Dg.Core.Paths;
using System.Collections;
using System.Collections.Immutable;
using System.Text;
using Dg.Core.Daemon;
using Dg.Core.Json;
using Dg.Core.Process;
using Dg.Daemon.Errors;

namespace Dg.Daemon.Jobs;

public sealed record GitOut(int Code, string Stdout);

public sealed record HeadState(string Sha, string Tree, ImmutableArray<string> Dirty, ImmutableArray<string> Hidden, bool Excludes);

public sealed record PinPlan(string CloneDir, string Commit, string? Tree);

/// <summary>The pinned-clone check of jobs/pin-check.ts: a git read, then the pure parseHead and judge.</summary>
public static class PinCheck
{
    private static readonly string[] HeadArgs = ["rev-parse", "HEAD", "HEAD^{tree}"];
    private static readonly string[] StatusArgs = ["status", "--porcelain", "--untracked-files=all"];
    private static readonly string[] IndexArgs = ["ls-files", "-v"];

    public static void AssertJobPinned(string name, SourcePaths paths, IReadOnlyDictionary<string, string?>? environment)
    {
        ArgumentNullException.ThrowIfNull(name);
        if (PlanOf(name, paths) is not { } plan)
            return;
        var env = GitEnvironment(environment);
        var head = RunGit(plan.CloneDir, HeadArgs, env);
        var status = RunGit(plan.CloneDir, StatusArgs, env);
        var index = RunGit(plan.CloneDir, IndexArgs, env);
        if (head is null || status is null || index is null)
            throw UnreadableClone(plan.CloneDir, name);
        Judge(name, plan, ParseHead(head, status, index, plan.CloneDir, name, HasLocalExcludes(plan.CloneDir, name)));
    }

    public static HeadState ParseHead(GitOut head, GitOut status, GitOut index, string clone, string name, bool excludes)
    {
        ArgumentNullException.ThrowIfNull(head);
        ArgumentNullException.ThrowIfNull(status);
        ArgumentNullException.ThrowIfNull(index);
        var lines = JsWhiteSpace.Trim(head.Stdout).Split('\n');
        var sha = lines[0];
        var tree = lines.Length > 1 ? lines[1] : "";
        if (head.Code != 0 || status.Code != 0 || index.Code != 0 || sha.Length == 0 || tree.Length == 0)
            throw UnreadableClone(clone, name);
        var dirty = ImmutableArray.CreateBuilder<string>();
        foreach (var line in status.Stdout.Split('\n'))
        {
            if (line.Length > 0)
                dirty.Add(line);
        }
        var hidden = ImmutableArray.CreateBuilder<string>();
        foreach (var line in index.Stdout.Split('\n'))
        {
            if (line.Length >= 2 && line[0] is (>= 'a' and <= 'z') or 'S' && line[1] == ' ')
                hidden.Add(line[2..]);
        }
        return new HeadState(sha, tree, dirty.ToImmutable(), hidden.ToImmutable(), excludes);
    }

    public static void Judge(string name, PinPlan plan, HeadState head)
    {
        ArgumentNullException.ThrowIfNull(plan);
        ArgumentNullException.ThrowIfNull(head);
        var again = $"Next: run dg job remove {name}, then dg job add it again.";
        if (head.Sha != plan.Commit)
            throw new DaemonCliException(
                $"dg job: the clone of \"{name}\" is at {head.Sha}, which is not the pinned commit {plan.Commit}. Next: run dg job update {name}, or dg job remove {name} and add it again."
            );
        if (plan.Tree is not null && head.Tree != plan.Tree)
            throw new DaemonCliException($"dg job: the tree of \"{name}\" is {head.Tree}, not the recorded tree {plan.Tree}. {again}");
        if (head.Hidden.Length > 0)
            throw new DaemonCliException(
                $"dg job: the clone of \"{name}\" hides tracked files from git with assume-unchanged or skip-worktree ({string.Join(", ", head.Hidden.Take(3))}). {again}"
            );
        if (head.Excludes)
            throw new DaemonCliException($"dg job: the clone of \"{name}\" has local ignore rules in .git/info/exclude. {again}");
        if (head.Dirty.Length > 0)
        {
            var shown = head.Dirty.Take(3).Select(line => line.Length > 3 ? line[3..] : "");
            throw new DaemonCliException($"dg job: the clone of \"{name}\" has uncommitted changes ({string.Join(", ", shown)}). {again}");
        }
    }

    private static PinPlan? PlanOf(string name, SourcePaths paths)
    {
        if (JobSources.FindRecordByJob(JobSources.ReadSourceRecords(paths), name) is not { Record: GitSourceRecord record } found)
            return null;
        if (record.Pin is { Kind: "sha256" })
            throw new DaemonCliException(
                $"dg job: \"{name}\" has a sha256 pin, and a job plugin pins a full commit SHA. Next: run dg job remove {name}, then dg job add it again."
            );
        return new PinPlan(JobNames.JobSourceDir(paths.JobsDir, found.Source), record.Pin?.Value ?? record.Sha, record.Tree);
    }

    private static Dictionary<string, string?> GitEnvironment(IReadOnlyDictionary<string, string?>? environment)
    {
        var env = new Dictionary<string, string?>(ProcessEnvironment.Comparer);
        if (environment is not null)
        {
            foreach (var (key, value) in environment)
                Keep(env, key, value);
            return env;
        }
        foreach (DictionaryEntry entry in Environment.GetEnvironmentVariables())
            Keep(env, (string)entry.Key, entry.Value as string);
        return env;
    }

    private static void Keep(Dictionary<string, string?> env, string key, string? value)
    {
        if (value is not null && !key.StartsWith("GIT_", StringComparison.Ordinal))
            env[key] = value;
    }

    private static GitOut? RunGit(string clone, string[] args, Dictionary<string, string?> env)
    {
        var start = new ProcessStart("git", ["-c", "core.fsmonitor=false", "-c", "core.excludesFile=/dev/null", .. args])
        {
            Cwd = clone,
            Environment = env,
            Stdin = StdinMode.Null,
        };
        try
        {
            var result = ProcessLauncher.Capture(start, Timeout.InfiniteTimeSpan);
            return result.Drained ? new GitOut(result.Status, Encoding.UTF8.GetString(result.Stdout.Span)) : null;
        }
        catch (Exception error) when (error is ProcessLaunchException or System.ComponentModel.Win32Exception or IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    private static bool HasLocalExcludes(string clone, string name)
    {
        var git = Path.Join(clone, ".git");
        var info = Path.Join(git, "info");
        var file = Path.Join(info, "exclude");
        if (File.Exists(git) || File.Exists(info) || Directory.Exists(file))
            throw UnreadableClone(clone, name);
        if (!File.Exists(file))
            return false;
        string text;
        try
        {
            text = Encoding.UTF8.GetString(File.ReadAllBytes(file));
        }
        catch (Exception error) when (error is IOException or UnauthorizedAccessException)
        {
            throw UnreadableClone(clone, name);
        }
        foreach (var line in text.Split('\n'))
        {
            if (JsWhiteSpace.Trim(line).Length > 0 && !line.StartsWith('#'))
                return true;
        }
        return false;
    }

    private static DaemonCliException UnreadableClone(string clone, string name) =>
        new($"dg job: cannot read the git clone of \"{name}\" at {clone}. Next: run dg job remove {name}, then dg job add it again.");
}
