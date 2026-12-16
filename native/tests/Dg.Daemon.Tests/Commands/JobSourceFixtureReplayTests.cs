using System.Text;
using System.Text.Json;
using Dg.Daemon.Tests.Commands.Job;

namespace Dg.Daemon.Tests.Commands;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class JobSourceFixtureReplayTests : IDisposable
{
    public static readonly string[] RequiredNames =
    [
        "job-source-add-git-yes",
        "job-source-add-git-ref-tag",
        "job-source-add-git-no-terminal",
        "job-source-add-git-declined",
        "job-source-add-git-password-refused",
        "job-source-add-git-percent-password-refused",
        "job-source-add-git-ext-refused",
        "job-source-add-git-dash-url-refused",
        "job-source-add-git-dash-ref-refused",
        "job-source-add-git-already-added",
        "job-source-add-git-no-block",
        "job-source-add-git-bad-ref",
        "job-source-add-git-build-failed",
        "job-source-add-git-symlink-package",
        "job-source-add-git-package-too-large",
        "job-source-add-git-clone-failed-stderr-with-password",
        "job-source-add-local-file",
        "job-source-add-local-file-symlink",
        "job-source-add-local-file-not-executable",
        "job-source-add-local-folder",
        "job-source-add-local-folder-no-block",
        "job-source-add-local-folder-package-too-large",
        "job-source-add-local-missing",
        "job-source-update-git-up-to-date",
        "job-source-update-git-changed-no-terminal",
        "job-source-update-git-changed-yes",
        "job-source-update-local-folder",
        "job-source-enable-setup-missing-answer",
        "job-source-enable-setup-not-private",
        "job-source-url-ipv6-host",
        "job-source-url-at-in-path",
        "job-source-url-uppercase-scheme",
        "job-source-url-drive-path",
        "job-source-url-percent-encoded-user",
    ];

    private readonly List<IDisposable> _owned = [];

    public static TheoryData<string> Names() => CommandFixtures.SourceNames();

    public void Dispose()
    {
        foreach (var item in _owned)
            item.Dispose();
    }

    [Fact]
    public void JobSourceFixtures_HoldEveryRequiredRowAndNoDuplicateName()
    {
        var names = CommandFixtures.All().Where(item => CommandFixtures.IsSource(item.Name)).Select(item => item.Name).ToArray();

        Assert.All(RequiredNames, required => Assert.Contains(required, names));
        Assert.Equal(names.Length, names.Distinct(StringComparer.Ordinal).Count());
    }

    [Fact]
    public void JobSourceFixtures_EveryRow_PinsTheGitEnvironmentThatKeepsTheShasStable()
    {
        var rows = CommandFixtures.All().Where(item => CommandFixtures.IsSource(item.Name)).ToArray();

        Assert.NotEmpty(rows);
        Assert.All(
            rows.Where(row => row.Body.TryGetProperty("repos", out _)),
            row =>
            {
                var env = row.Body.GetProperty("gitEnv");
                Assert.Equal("/dev/null", env.GetProperty("GIT_CONFIG_GLOBAL").GetString());
                Assert.Equal("1", env.GetProperty("GIT_CONFIG_NOSYSTEM").GetString());
                foreach (var key in new[] { "GIT_AUTHOR_NAME", "GIT_AUTHOR_EMAIL", "GIT_AUTHOR_DATE", "GIT_COMMITTER_NAME", "GIT_COMMITTER_EMAIL", "GIT_COMMITTER_DATE" })
                    Assert.True(env.TryGetProperty(key, out _), key);
            }
        );
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task JobSourceVerb_FixtureArgvInTheFixtureHome_GivesTheBunStdoutStderrExitCodeConfigAndSourcesBytes(string name)
    {
        Assert.SkipUnless(!OperatingSystem.IsWindows() && GitRepo.Available, "needs git and POSIX modes");
        var item = CommandFixtures.All().Single(candidate => candidate.Name == name);
        var rig = new SourceRig();
        _owned.Add(rig);
        var repos = SeedRepos(item);
        var tokens = new Tokens(rig.Lifecycle, 0);
        Seed(rig, item, tokens);
        if (item.Body.TryGetProperty("before", out var before))
        {
            foreach (var step in before.EnumerateArray())
                Assert.Equal(0, await rig.RunAsync([.. step.EnumerateArray().Select(arg => Expand(arg.GetString()!, repos, tokens))]));
            rig.Lifecycle.ClearOutput();
        }
        CommitTheRest(item, repos);
        if (item.Body.TryGetProperty("changes", out var changes))
            foreach (var change in changes.EnumerateArray())
                File.WriteAllText(tokens.Apply(change.GetProperty("path").GetString()!), tokens.Apply(change.GetProperty("text").GetString()!));
        rig.Prompter.Terminal = item.Body.TryGetProperty("terminal", out var terminal) && terminal.GetBoolean();
        if (rig.Prompter.Terminal)
            rig.Prompter.OnQuestion = question =>
            {
                var error = rig.Lifecycle.Host.Error;
                error.Write(question);
                error.Flush();
            };
        if (item.Body.TryGetProperty("answers", out var answers))
            rig.Prompter.Enqueue([.. answers.EnumerateArray().Select(answer => answer.GetString())]);

        var exit = await rig.RunAsync([.. item.Argv.Select(arg => Expand(arg, repos, tokens))]);

        var expect = item.Expect;
        Assert.Equal(Expand(expect.GetProperty("stdout").GetString()!, repos, tokens), rig.Stdout);
        Assert.Equal(Expand(expect.GetProperty("stderr").GetString()!, repos, tokens), rig.Stderr);
        Assert.Equal(expect.GetProperty("exit").GetInt32(), exit);
        foreach (var file in expect.GetProperty("files").EnumerateObject())
        {
            var path = tokens.Apply(file.Name);
            if (file.Value.TryGetProperty("absent", out var absent) && absent.GetBoolean())
                Assert.False(Path.Exists(path), path);
            else
                Assert.Equal(Encoding.UTF8.GetBytes(Expand(file.Value.GetProperty("text").GetString()!, repos, tokens)), File.ReadAllBytes(path));
        }
    }

    private static IReadOnlyDictionary<string, string> FilesOf(JsonElement commit) =>
        commit.TryGetProperty("files", out var set)
            ? set.EnumerateObject().ToDictionary(file => file.Name, file => file.Value.GetString()!)
            : GitRepo.RunScript;

    private static void Tag(GitRepo repo, JsonElement commit)
    {
        if (commit.TryGetProperty("tag", out var tag))
            GitRepo.Run(repo.Dir, "tag", "-a", tag.GetString()!, "-m", tag.GetString()!);
    }

    private Dictionary<string, GitRepo> SeedRepos(CommandCase item)
    {
        var repos = new Dictionary<string, GitRepo>(StringComparer.Ordinal);
        if (!item.Body.TryGetProperty("repos", out var spec))
            return repos;
        foreach (var repo in spec.EnumerateObject())
        {
            var first = repo.Value.GetProperty("commits")[0];
            var created = first.TryGetProperty("symlink", out var link) && link.GetBoolean()
                ? GitRepo.CreateWithPackageSymlink()
                : GitRepo.Create(first.GetProperty("dg").GetRawText(), FilesOf(first));
            _owned.Add(created);
            Tag(created, first);
            repos[repo.Name] = created;
        }
        return repos;
    }

    private static void CommitTheRest(CommandCase item, Dictionary<string, GitRepo> repos)
    {
        if (!item.Body.TryGetProperty("repos", out var spec))
            return;
        foreach (var repo in spec.EnumerateObject())
        {
            foreach (var commit in repo.Value.GetProperty("commits").EnumerateArray().Skip(1))
            {
                repos[repo.Name].Commit(commit.GetProperty("dg").GetRawText(), FilesOf(commit));
                Tag(repos[repo.Name], commit);
            }
        }
    }

    private static string Expand(string text, Dictionary<string, GitRepo> repos, Tokens tokens)
    {
        var expanded = text;
        foreach (var (name, repo) in repos)
        {
            expanded = expanded
                .Replace($"$REPO_{name}", repo.Url, StringComparison.Ordinal)
                .Replace($"$SHA12_{name}", repo.Head[..12], StringComparison.Ordinal)
                .Replace($"$SHA_{name}", repo.Head, StringComparison.Ordinal)
                .Replace($"$TREE_{name}", repo.Tree, StringComparison.Ordinal);
        }
        return tokens.Apply(expanded);
    }

    private static void Seed(SourceRig rig, CommandCase item, Tokens tokens)
    {
        var home = item.Body.GetProperty("home");
        if (home.TryGetProperty("config", out var config))
            File.WriteAllText(rig.Lifecycle.Paths.DaemonConfigPath, tokens.Apply(config.GetRawText()));
        if (home.TryGetProperty("files", out var files))
            foreach (var file in files.EnumerateArray())
            {
                var path = tokens.Apply(file.GetProperty("path").GetString()!);
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                if (file.TryGetProperty("link", out var link))
                {
                    File.CreateSymbolicLink(path, tokens.Apply(link.GetString()!));
                    continue;
                }
                File.WriteAllText(path, tokens.Apply(file.GetProperty("text").GetString()!));
                if (file.TryGetProperty("mode", out var mode))
                    File.SetUnixFileMode(path, (UnixFileMode)Convert.ToInt32(mode.GetString(), 8));
            }
    }
}
