using System.Runtime.InteropServices;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Collections.Immutable;
using Dg.Daemon.Commands.Job;
using Dg.Daemon.Jobs;
using Dg.Daemon.Tests.Jobs;

namespace Dg.Daemon.Tests.Commands.Job;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
internal static class UpdateSourceFixtures
{
    public static void MarkSetupDone(SourceRig rig, string source, params string[] jobs)
    {
        var root = JsonNode.Parse(rig.SourcesText)!.AsObject();
        root[source]!.AsObject()["setupDone"] = new JsonArray([.. jobs.Select(job => (JsonNode)JsonValue.Create(job)!)]);
        File.WriteAllText(rig.Lifecycle.Paths.JobSourcesPath, root.ToJsonString());
    }
}

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class UpdateSourceTests : IDisposable
{
    private readonly List<IDisposable> _owned = [];

    public void Dispose()
    {
        foreach (var item in _owned)
            item.Dispose();
    }

    private (SourceRig Rig, GitRepo Repo) Added(string dg)
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows() && GitRepo.Available, "needs git and POSIX modes");
        var rig = new SourceRig();
        var repo = GitRepo.Create(dg);
        _owned.Add(rig);
        _owned.Add(repo);
        Assert.Equal(0, rig.RunAsync("job", "add", "--yes", "--name", "src", repo.Url).GetAwaiter().GetResult());
        rig.Lifecycle.Events.Clear();
        return (rig, repo);
    }

    [Fact]
    public async Task JobUpdate_SourceAtTheSameCommit_SaysItIsUpToDate()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        var before = rig.SourcesText;

        var exit = await rig.RunAsync("job", "update", "bot");

        Assert.Equal(0, exit);
        Assert.Contains($"source \"src\" is up to date at {repo.Head[..12]}\n", rig.Stdout);
        Assert.Equal(before, rig.SourcesText);
    }

    [Fact]
    public async Task JobUpdate_EveryGitRun_HoldsCoreHooksPathExactlyOnce()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        repo.Commit(GitRepo.Declaration());
        var processes = new PhaseProcesses(rig.Processes, rig.Registry);
        rig.Processes = processes;

        var exit = await rig.RunAsync("job", "update", "--yes", "bot");

        Assert.Equal(0, exit);
        Assert.NotEmpty(processes.Git);
        Assert.All(processes.Git, start => Assert.Single(start.Arguments, argument => argument.Contains("core.hooksPath", StringComparison.Ordinal)));
    }

    [Fact]
    public async Task JobUpdate_ChangedTreeWithNoTerminalAndNoYes_RefusesWithTheBunTextAndKeepsTheRecord()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        var old = repo.Head;
        var before = rig.SourcesText;
        var next = repo.Commit(GitRepo.Declaration());
        rig.Prompter.Terminal = false;

        var exit = await rig.RunAsync("job", "update", "bot");

        Assert.Equal(1, exit);
        Assert.Contains($"src: {old[..12]} -> {next[..12]}\n", rig.Stdout);
        Assert.Contains("job update: consent needs a terminal — run this command in a terminal yourself, or give --yes", rig.Stderr);
        Assert.Equal(before, rig.SourcesText);
    }

    [Theory]
    [InlineData("n")]
    [InlineData("")]
    public async Task JobUpdate_ChangedTreeOnATerminalThatDeclines_StaysAtTheOldCommit(string answer)
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        var old = repo.Head;
        var before = rig.SourcesText;
        repo.Commit(GitRepo.Declaration());
        rig.Prompter.Terminal = true;
        rig.Prompter.Enqueue(answer);

        var exit = await rig.RunAsync("job", "update", "bot");

        Assert.Equal(1, exit);
        Assert.Equal(["Update to this commit? [y/N] "], rig.Prompter.Questions);
        Assert.Contains($"job update: declined; source \"src\" stays at {old[..12]}", rig.Stderr);
        Assert.Equal(before, rig.SourcesText);
    }

    [Fact]
    public async Task JobUpdate_ChangedTreeWithYes_StoresTheNewShaAndTreeAndPrintsTheUpdatedLine()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        var old = repo.Head;
        var next = repo.Commit(GitRepo.Declaration());

        var exit = await rig.RunAsync("job", "update", "--yes", "bot");

        Assert.Equal(0, exit);
        Assert.Contains($"updated source \"src\" {old[..12]} -> {next[..12]}\n", rig.Stdout);
        var record = JsonDocument.Parse(rig.SourcesText).RootElement.GetProperty("src");
        Assert.Equal(next, record.GetProperty("sha").GetString());
        Assert.Equal(repo.Tree, record.GetProperty("tree").GetString());
    }

    [Fact]
    public async Task JobUpdate_ChangedDeclaration_ShowsTheRequestAndTheChangedLinesBeforeTheQuestion()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        repo.Commit("""{"jobs":{"bot":{"argv":["./bin/run","--new"],"continuous":true}}}""");
        rig.Prompter.Terminal = true;
        rig.Prompter.Enqueue("y");

        var exit = await rig.RunAsync("job", "update", "bot");

        Assert.Equal(0, exit);
        Assert.Contains("source: src\n", rig.Stdout);
        Assert.Contains("changed job bot.argv: ./bin/run -> ./bin/run --new\n", rig.Stdout);
        Assert.Equal(["Apply these changes? [y/N] "], rig.Prompter.Questions);
        Assert.Contains("replaced bot.argv\n", rig.Stdout);
    }

    [Fact]
    public async Task JobUpdate_SignalAfterTheEntriesAreWritten_RestoresTheConfigTheRecordAndTheCloneAndWritesNothingLater()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        var old = repo.Head;
        var config = rig.ConfigText;
        var sources = rig.SourcesText;
        repo.Commit("""{"jobs":{"bot":{"argv":["./bin/run","--new"],"continuous":true}}}""");
        rig.ThrowOnExit = false;
        var written = false;
        rig.OnPhase = phase =>
        {
            if (phase != SourcePhase.EntriesWritten)
                return;
            written = rig.ConfigText.Contains("--new", StringComparison.Ordinal);
            rig.Signals.RaiseAsync(PosixSignal.SIGINT).AsTask().GetAwaiter().GetResult();
        };

        await Record.ExceptionAsync(() => rig.RunAsync("job", "update", "--yes", "bot").WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken));

        Assert.True(written);
        Assert.Equal([130], rig.Exits);
        Assert.Equal(config, rig.ConfigText);
        Assert.Equal(sources, rig.SourcesText);
        Assert.Equal(old, GitRepo.Run(Path.Combine(rig.Lifecycle.Paths.JobsDir, "src"), "rev-parse", "HEAD"));
        Assert.DoesNotContain("rollback also failed", rig.Stderr);
    }

    [Fact]
    public async Task JobUpdate_SignalAfterTheSourceRecordIsWritten_KeepsTheNewConfigTheNewRecordAndTheNewClone()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        repo.Commit("""{"jobs":{"bot":{"argv":["./bin/run","--new"],"continuous":true}}}""");
        var next = repo.Head;
        rig.ThrowOnExit = false;
        rig.Lifecycle.OnStdout = text =>
        {
            if (text.StartsWith("updated source", StringComparison.Ordinal))
                rig.Signals.RaiseAsync(PosixSignal.SIGINT).AsTask().GetAwaiter().GetResult();
        };

        var exit = await rig.RunAsync("job", "update", "--yes", "bot").WaitAsync(TimeSpan.FromSeconds(30), TestContext.Current.CancellationToken);

        Assert.Equal(0, exit);
        Assert.Equal([130], rig.Exits);
        Assert.Contains("--new", rig.ConfigText, StringComparison.Ordinal);
        Assert.Equal(next, JsonDocument.Parse(rig.SourcesText).RootElement.GetProperty("src").GetProperty("sha").GetString());
        Assert.Equal(next, GitRepo.Run(Path.Combine(rig.Lifecycle.Paths.JobsDir, "src"), "rev-parse", "HEAD"));
        Assert.DoesNotContain("rollback also failed", rig.Stderr);
    }

    [Fact]
    public async Task JobUpdate_ConfigChangedDuringTheQuestion_RefusesAndChangesNothing()
    {
        var (rig, repo) = Added(GitRepo.Declaration());
        repo.Commit(GitRepo.Declaration());
        rig.Prompter.Terminal = true;
        rig.Prompter.Enqueue("y");
        var before = rig.SourcesText;
        rig.Prompter.OnQuestion = _ =>
        {
            var config = JsonNode.Parse(rig.ConfigText)!.AsObject();
            config["jobs"]!.AsObject()["intruder"] = JsonNode.Parse("""{"continuous":true,"argv":["/bin/true"],"cwd":"/"}""");
            File.WriteAllText(rig.Lifecycle.Paths.DaemonConfigPath, config.ToJsonString());
        };

        var exit = await rig.RunAsync("job", "update", "bot");

        Assert.Equal(1, exit);
        Assert.Contains("job update: the source or the daemon config changed during the question — nothing was changed", rig.Stderr);
        Assert.Equal(before, rig.SourcesText);
    }

    [Fact]
    public async Task JobUpdate_ChangedCredentialSource_ClearsTheJobFromSetupDoneAndPointsAtJobSetup()
    {
        var withSource = (string id) =>
            "{\"jobs\":{\"bot\":{\"argv\":[\"./bin/run\"],\"continuous\":true,\"credentials\":[\"token\"]}},\"credentials\":{\"token\":{\"source\":{\"type\":\"aws-secretsmanager\",\"secretId\":\"" + id + "\",\"region\":\"r\"}}}}";
        var (rig, repo) = Added(withSource("a"));
        UpdateSourceFixtures.MarkSetupDone(rig, "src", "bot");
        repo.Commit(withSource("b"));

        var exit = await rig.RunAsync("job", "update", "--yes", "bot");

        Assert.Equal(0, exit);
        Assert.Contains("next: dg job setup bot\n", rig.Stdout);
        var done = JsonDocument.Parse(rig.SourcesText).RootElement.GetProperty("src").GetProperty("setupDone");
        Assert.DoesNotContain("bot", done.EnumerateArray().Select(item => item.GetString()));
    }

    [Fact]
    public void ResetSetupOnSourceChange_JobWhoseCredentialSourceChanged_IsRemovedFromSetupDoneAndListedAsReset()
    {
        var was = JobFixtures.Parse("""{"token":{"source":{"type":"aws-secretsmanager","secretId":"a"}}}""");
        var now = JobFixtures.Parse("""{"token":{"source":{"type":"aws-secretsmanager","secretId":"b"}}}""");
        var jobs = new[] { new DeclaredJob("bot", JobFixtures.Parse("""{"credentials":["token"]}""")), new DeclaredJob("other", JobFixtures.Parse("""{"credentials":[]}""")) };

        var result = SourceUpdates.ResetSetupOnSourceChange(was, ["bot", "other"], now, [.. jobs]);

        Assert.Equal(["bot"], result.Reset.ToArray());
        Assert.Equal(["other"], result.SetupDone!.Value.ToArray());
    }

    [Fact]
    public void ResetSetupOnSourceChange_RecordWithNoSetupDone_ResetsNothingAndLeavesTheMarkAbsent()
    {
        var empty = JobFixtures.Parse("{}");

        var result = SourceUpdates.ResetSetupOnSourceChange(empty, null, empty, []);

        Assert.Empty(result.Reset);
        Assert.Null(result.SetupDone);
    }
}
