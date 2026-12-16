using System.Diagnostics;
using Dg.Parity.Tests.Harness;
using static Dg.Parity.Tests.Daemon.JobVerbRig;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeJobSourceWorkflowTests
{
    private const string Secret = "fixture-source-secret-6d2f90";
    private const string Declaration =
        """{"name":"fixture","dg":{"jobs":{"bot":{"argv":["./bin/run"],"continuous":true,"credentials":["token"]}},"credentials":{"token":{"prompt":"Token","required":true}}}}""";

    private static readonly (string Key, string Value)[] GitEnv =
    [
        ("GIT_AUTHOR_NAME", "bot"), ("GIT_AUTHOR_EMAIL", "bot@example.invalid"), ("GIT_AUTHOR_DATE", "2026-01-01T00:00:00Z"),
        ("GIT_COMMITTER_NAME", "bot"), ("GIT_COMMITTER_EMAIL", "bot@example.invalid"), ("GIT_COMMITTER_DATE", "2026-01-01T00:00:00Z"),
        ("GIT_CONFIG_GLOBAL", "/dev/null"), ("GIT_CONFIG_NOSYSTEM", "1"),
    ];

    private static string Git(string cwd, params string[] args)
    {
        var info = new ProcessStartInfo("git") { WorkingDirectory = cwd, RedirectStandardOutput = true, RedirectStandardError = true };
        foreach (var arg in args)
            info.ArgumentList.Add(arg);
        foreach (var (key, value) in GitEnv)
            info.Environment[key] = value;
        using var process = Process.Start(info)!;
        var output = process.StandardOutput.ReadToEnd();
        process.WaitForExit();
        return process.ExitCode == 0 ? output.Trim() : throw new InvalidOperationException($"git {string.Join(' ', args)} failed");
    }

    private static string MakeRepo(NativeHome home)
    {
        var dir = Directory.CreateDirectory(Path.Combine(home.Root, "repo")).FullName;
        Git(dir, "init", "-b", "main");
        Directory.CreateDirectory(Path.Combine(dir, "bin"));
        File.WriteAllText(Path.Combine(dir, "bin", "run"), "#!/bin/sh\nexec sleep 600\n");
        File.SetUnixFileMode(Path.Combine(dir, "bin", "run"), (UnixFileMode)Convert.ToInt32("755", 8));
        File.WriteAllText(Path.Combine(dir, "package.json"), Declaration);
        Git(dir, "add", "-A");
        Git(dir, "commit", "-m", "fixture");
        return dir;
    }

    private static Task<RunResult> VerbAsync(NativeHome home, int port, params string[] argv) =>
        Proc.RunAsync(home.Install, Expand(argv, home), EnvOf(home, port, native: true, GitEnv), Path.GetDirectoryName(home.Install)!, "", true, Limit);

    [Fact]
    public async Task JobSourceVerbs_GitSourceAddEnableRotateUpdateRemove_RunAgainstANativeDaemonWithNoDgCore()
    {
        Linux();
        using var home = new NativeHome();
        Stamp(home);
        SeedConfig(home);
        var port = NativeHome.FreePort();
        var daemon = home.Start(port);
        try
        {
            await daemon.WaitForPidFileAsync(home.Paths.PidPath);
            var repo = MakeRepo(home);
            var answers = Path.Combine(home.Root, "answers.json");
            File.WriteAllText(answers, $$$$"""{"version":1,"credentials":{"token":{"value":"{{{{Secret}}}}"}}}""");
            File.SetUnixFileMode(answers, UnixFileMode.UserRead | UnixFileMode.UserWrite);

            var added = await VerbAsync(home, port, "job", "add", "--yes", "--name", "fixture", $"file://{repo}");
            var enabled = await VerbAsync(home, port, "job", "enable", "bot", "--setup", answers);
            var tokenFile = Path.Combine(home.Paths.GrantsDir, "fixture.token");
            var oldToken = (await File.ReadAllTextAsync(tokenFile, TestContext.Current.CancellationToken)).Trim();
            var rotated = await VerbAsync(home, port, "job", "setup", "bot", "--rotate-token");
            var newToken = (await File.ReadAllTextAsync(tokenFile, TestContext.Current.CancellationToken)).Trim();
            var headers = (string token) => new Dictionary<string, string> { ["X-Dg-Grant-Prefix"] = "fixture", ["X-Dg-Grant-Token"] = token };
            using var http = new HttpClient();
            var refused = await Post(http, port, headers(oldToken));
            var accepted = await Post(http, port, headers(newToken));
            File.AppendAllText(Path.Combine(repo, "bin", "run"), "# changed\n");
            Git(repo, "commit", "-am", "change");
            var stopped = await VerbAsync(home, port, "job", "stop", "bot");
            var updated = await VerbAsync(home, port, "job", "update", "--yes", "bot");
            var removed = await VerbAsync(home, port, "job", "remove", "bot");

            Assert.True(added.Exit == 0, added.Stderr);
            Assert.True(enabled.Exit == 0, enabled.Stderr);
            Assert.True(rotated.Exit == 0, rotated.Stderr);
            Assert.NotEqual(oldToken, newToken);
            Assert.Equal(401, refused);
            Assert.Equal(200, accepted);
            Assert.True(updated.Exit == 0, updated.Stderr);
            Assert.True(stopped.Exit == 0, stopped.Stderr);
            Assert.True(removed.Exit == 0, removed.Stderr);
            Assert.All(home.ShimCalls, call => Assert.Equal("daemon __prestart", call));
            Assert.DoesNotContain(Secret, added.Stdout + added.Stderr + enabled.Stdout + enabled.Stderr + rotated.Stdout + rotated.Stderr + daemon.Stderr);
            Assert.DoesNotContain(Secret, string.Concat(Directory.EnumerateFiles(home.Paths.LogDir, "*", SearchOption.AllDirectories).Select(File.ReadAllText)));
        }
        finally
        {
            await daemon.StopAsync();
        }
    }

    private static async Task<int> Post(HttpClient http, int port, Dictionary<string, string> headers)
    {
        using var request = new HttpRequestMessage(HttpMethod.Post, $"http://127.0.0.1:{port}/service-api/v1/credentials") { Content = new StringContent("""{"operation":"list"}""") };
        request.Content.Headers.ContentType = new("application/json");
        foreach (var (name, value) in headers)
            request.Headers.TryAddWithoutValidation(name, value);
        using var response = await http.SendAsync(request, TestContext.Current.CancellationToken);
        return (int)response.StatusCode;
    }
}
