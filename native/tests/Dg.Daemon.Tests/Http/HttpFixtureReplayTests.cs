using Dg.Core.Json;
using Dg.Daemon.Tests.Serve;

namespace Dg.Daemon.Tests.Http;

public sealed class HttpFixtureReplayTests
{
    private const string PendingCliSocket = "pending slice 9: /cli socket";

    private static readonly string[] Files = ["start", "attach", "chat-code", "sessions", "guards", "pages", "routes"];

    public static TheoryData<string, string> Scenarios()
    {
        var data = new TheoryData<string, string>();
        foreach (var file in Files)
        {
            foreach (var scenario in FixtureJson.Load("http", $"{file}.json").List("scenarios"))
                data.Add(file, scenario.Text("name"));
        }
        return data;
    }

    private static JsValue Find(string file, string name) =>
        FixtureJson.Load("http", $"{file}.json").List("scenarios").Single(scenario => scenario.Text("name") == name);

    [Fact]
    public void Manifest_ListsTheFiveHeadersAndEveryRequiredScenarioExistsOnce()
    {
        var manifest = FixtureJson.Load("http", "manifest.json");
        var names = Files.SelectMany(file => FixtureJson.Load("http", $"{file}.json").List("scenarios").Select(scenario => scenario.Text("name"))).ToList();

        Assert.Equal(HttpFixtureRunner.ListedHeaders, manifest.List("listedHeaders").Select(item => item.AsString()));
        Assert.Equal(names.Count, names.Distinct().Count());
        foreach (var required in manifest.List("required"))
            Assert.Contains(required.AsString(), names);
        string[] must =
        [
            "start-ok", "start-parser-texts", "start-capacity-429", "attach-branches", "attach-limiter", "chat-code-bearer", "chat-code-owner",
            "chat-exchange-limiter", "page-codes-cap-17", "sessions-clear-owner", "sessions-clear-pinned-origin", "sessions-local", "guards-host",
            "local-pages", "not-found", "pair-404", "status-ok",
        ];
        foreach (var name in must)
            Assert.Contains(name, names);
    }

    [Fact]
    public void Fixtures_EveryStepNamesItsRequestAndAnswerAndKeepsTheFiveHeaderKeysUnlessItIsAFourOhFour()
    {
        foreach (var file in Files)
        {
            foreach (var scenario in FixtureJson.Load("http", $"{file}.json").List("scenarios"))
            {
                var steps = scenario.List("steps");
                Assert.NotEmpty(steps);
                Assert.Equal(steps.Count, steps.Select(step => step.Text("name")).Distinct().Count());
                foreach (var step in steps)
                {
                    var response = step.At("response");
                    var headers = response.At("headers");
                    if (response.Long("status") == 404 && headers.Properties.Count == 0)
                        continue;
                    foreach (var name in HttpFixtureRunner.ListedHeaders)
                        Assert.True(headers.TryGetProperty(name, out _), $"{scenario.Text("name")}/{step.Text("name")} lacks {name}");
                }
            }
        }
    }

    [Theory]
    [MemberData(nameof(Scenarios))]
    public async Task Native_ReplaysTheBunScenario_WithTheSameStatusListedHeadersAndBody(string file, string name)
    {
        var scenario = Find(file, name);
        await using var run = ServeSessions.NewRun(start: false);
        foreach (var (key, value) in scenario.Has("env") ? scenario.At("env").Properties : [])
            run.Env[key] = value.AsString();
        if (scenario.Has("config"))
        {
            var configPath = ServeSessions.PathsOf(run).DaemonConfigPath;
            Dg.Core.Files.PrivateFile.EnsureDirectory(Path.GetDirectoryName(configPath)!);
            File.WriteAllText(configPath, System.Text.Encoding.UTF8.GetString(JsJson.Stringify(scenario.At("config"))).Replace("@@extension-origin@@", HttpFixtureRunner.ExtensionOrigin(), StringComparison.Ordinal));
        }
        run.Start();
        await run.WaitForPidFileAsync();
        var cwd = Directory.CreateDirectory(Path.Combine(run.Root, "cwd")).FullName;
        var runner = new HttpFixtureRunner(run, ServeSessions.OwnerOf(run), Path.GetFullPath(cwd));

        foreach (var step in scenario.List("steps"))
        {
            if (step.Has("cliAttach"))
            {
                TestContext.Current.SendDiagnosticMessage($"{name}/{step.Text("name")} skipped: {PendingCliSocket}");
                continue;
            }
            var request = step.At("request");
            var times = request.Has("times") ? (int)request.Long("times") : 1;
            for (var i = 0; i < times; i++)
            {
                var reply = await runner.SendAsync(request, TestContext.Current.CancellationToken);
                runner.Check($"{name}/{step.Text("name")}#{i + 1}", step, reply);
            }
        }
    }
}
