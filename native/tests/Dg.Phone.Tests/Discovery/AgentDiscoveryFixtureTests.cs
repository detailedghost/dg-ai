using System.Text.Json;
using Dg.Core.Paths;
using Dg.Phone.Discovery;
using Dg.Phone.Receive;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Tests.Discovery;

public sealed class AgentDiscoveryFixtureTests
{
    private static readonly JsonElement Scenarios = LoadScenarios();

    public static TheoryData<string> Names()
    {
        var names = new TheoryData<string>();
        foreach (var scenario in Scenarios.EnumerateArray())
            names.Add(scenario.Text("name"));
        return names;
    }

    private static JsonElement LoadScenarios()
    {
        using var document = PhoneFixtures.Load("names/discovery.json");
        return document.RootElement.GetProperty("scenarios").Clone();
    }

    [Theory]
    [MemberData(nameof(Names))]
    public void Discover_Scenario_FindsTheSameAgentsAsTheBun(string name)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "the fixture builds POSIX symlinks");
        var scenario = Scenarios.EnumerateArray().First(item => item.Text("name") == name);
        var root = RealPath.Resolve(Directory.CreateTempSubdirectory("dg-names-").FullName)!;
        try
        {
            Build(root, scenario);

            var found = Discover(root, scenario);

            Assert.Equal(Expected(scenario), found);
        }
        finally
        {
            Directory.Delete(root, recursive: true);
        }
    }

    private static string Resolve(string root, string text) => text.Replace("@ROOT@", root, StringComparison.Ordinal);

    private static void Build(string root, JsonElement scenario)
    {
        Directory.CreateDirectory(Path.Join(root, "work"));
        Directory.CreateDirectory(Path.Join(root, "home"));
        if (scenario.TryGetProperty("files", out var files))
        {
            foreach (var file in files.EnumerateArray())
            {
                var path = Path.Join(root, file.Text("path"));
                Directory.CreateDirectory(Path.GetDirectoryName(path)!);
                if (file.TryGetProperty("symlinkTo", out var target))
                {
                    File.CreateSymbolicLink(path, Path.Join(root, target.GetString()!));
                    continue;
                }
                var content = Resolve(root, file.TryGetProperty("content", out var c) ? c.GetString()! : "");
                if (file.TryGetProperty("pad", out var pad))
                    content = content.PadRight(pad.GetInt32(), ' ');
                File.WriteAllText(path, content, new System.Text.UTF8Encoding(false));
                if (file.TryGetProperty("mtime", out var mtime))
                    File.SetLastWriteTimeUtc(path, DateTimeOffset.FromUnixTimeSeconds(mtime.GetInt64()).UtcDateTime);
            }
        }
        if (scenario.TryGetProperty("daemon", out var daemon))
            BuildDaemon(Path.Join(root, "dg", "daemon.db"), daemon);
    }

    private static void BuildDaemon(string path, JsonElement daemon)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        var columns = daemon.Text("columns");
        using (var connection = new SqliteConnection($"Data Source={path};Pooling=False"))
        {
            connection.Open();
            Run(
                connection,
                columns switch
                {
                    "full" => "CREATE TABLE sessions (id TEXT, cwd TEXT, agent_identity TEXT, state TEXT, friendly_name TEXT)",
                    "no-friendly" => "CREATE TABLE sessions (id TEXT, cwd TEXT, agent_identity TEXT, state TEXT)",
                    _ => "CREATE TABLE sessions (id TEXT, state TEXT)",
                }
            );
            foreach (var row in daemon.GetProperty("rows").EnumerateArray())
            {
                using var command = connection.CreateCommand();
                command.CommandText = columns switch
                {
                    "full" => "INSERT INTO sessions VALUES ($id, $cwd, $agent, $state, $friendly)",
                    "no-friendly" => "INSERT INTO sessions VALUES ($id, $cwd, $agent, $state)",
                    _ => "INSERT INTO sessions VALUES ($id, $state)",
                };
                command.Parameters.AddWithValue("$id", row.Text("id"));
                command.Parameters.AddWithValue("$state", row.Text("state"));
                if (columns != "missing")
                {
                    command.Parameters.AddWithValue("$cwd", row.Text("cwd"));
                    command.Parameters.AddWithValue(
                        "$agent",
                        row.GetProperty("agent_identity") is { ValueKind: JsonValueKind.String } agent
                            ? agent.GetString()
                            : DBNull.Value
                    );
                }
                if (columns == "full")
                    command.Parameters.AddWithValue("$friendly", DBNull.Value);
                command.ExecuteNonQuery();
            }
        }
    }

    private static void Run(SqliteConnection connection, string sql)
    {
        using var command = connection.CreateCommand();
        command.CommandText = sql;
        command.ExecuteNonQuery();
    }

    private static List<DiscoveredAgent> Discover(string root, JsonElement scenario)
    {
        Dictionary<string, string?> env = new(StringComparer.Ordinal);
        if (scenario.TryGetProperty("env", out var vars))
        {
            foreach (var item in vars.EnumerateObject())
                env[item.Name] = Resolve(root, item.Value.GetString()!);
        }
        var discovery = new AgentDiscovery(
            new AgentDiscoveryOptions
            {
                Env = env,
                Home = Path.Join(root, "home"),
                SessionsDir = Path.Join(root, "dg", "sessions"),
                DaemonDb = Path.Join(root, "dg", "daemon.db"),
                SessionId = scenario.TryGetProperty("sessionId", out var id) ? id.GetString() : null,
                Cwd = Path.Join(root, scenario.TryGetProperty("cwd", out var cwd) ? cwd.GetString()! : "work"),
                Time = new FixedTime(scenario.GetProperty("now").GetInt64()),
            }
        );
        return [.. discovery.Discover()];
    }

    private static List<DiscoveredAgent> Expected(JsonElement scenario) =>
        [
            .. scenario
                .GetProperty("agents")
                .EnumerateArray()
                .Select(item => new DiscoveredAgent(
                    item.Text("runtime"),
                    JsText.Str(item.GetProperty("name"))!,
                    item.Text("handle"),
                    item.GetProperty("current").GetBoolean(),
                    item.TryGetProperty("activeAt", out var at) ? at.GetInt64() : null
                )),
        ];

    private sealed class FixedTime(long seconds) : TimeProvider
    {
        public override DateTimeOffset GetUtcNow() => DateTimeOffset.FromUnixTimeSeconds(seconds);
    }
}
