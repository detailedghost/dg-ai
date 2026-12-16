using System.Runtime.Versioning;
using System.Text;
using System.Text.Json.Nodes;
using Dg.Core.Credentials;

namespace Dg.Daemon.Tests.Rig;

internal sealed record WsAnswer(int Status, string Text, bool NoSniff)
{
    public override string ToString() => $"WsAnswer {{ Status = {Status}, NoSniff = {NoSniff} }}";
}

internal interface IWsDriver : IAsyncDisposable
{
    WsBinding Binding { get; }

    string ConfigPath { get; }

    Task<WsAnswer> HttpAsync(string method, string path, IReadOnlyDictionary<string, string> headers, string? body);

    Task<WsAnswer> OpenAsync(string socket, string? origin, string query, string? bearer);

    Task<WsAnswer> OpenCliAsync(string socket, string? origin, string? sessionId, string? token, IReadOnlyDictionary<string, string> headers);

    Task SendAsync(string socket, string text);

    Task<string?> NextAsync(string socket, TimeSpan wait);

    Task<(int Code, string Reason)?> ClosedAsync(string socket, TimeSpan wait);

    Task AdvanceAsync(int ms);

    Task SigtermAsync();

    Task CloseAsync(string socket);
}

internal static class WsReplay
{
    public const string HostCapScenario = "payload-over-host-cap";
    private static readonly TimeSpan FrameWait = TimeSpan.FromSeconds(3);
    private static readonly TimeSpan Quiet = TimeSpan.FromMilliseconds(150);

    public static async Task RunAsync(JsonNode scenario, IWsDriver driver)
    {
        var binding = driver.Binding;
        if (!OperatingSystem.IsWindows())
            MakeBin(scenario, binding.Cwd);
        foreach (var def in scenario["sessions"]?.AsArray() ?? new JsonArray())
        {
            var cwd = binding.Text(def!["cwd"]!.GetValue<string>());
            Directory.CreateDirectory(cwd);
            var body = new JsonObject { ["cwd"] = cwd };
            foreach (var key in new[] { "role", "agentIdentity", "workset" })
            {
                if (def[key] is { } value)
                    body[key] = value.DeepClone();
            }
            var answer = await driver.HttpAsync("POST", "/start", Owner(binding, json: true), body.ToJsonString());
            Assert.Equal(200, answer.Status);
            var started = JsonNode.Parse(answer.Text)!;
            binding.Sessions[def["name"]!.GetValue<string>()] = new BoundSession(
                started["sessionId"]!.GetValue<string>(),
                new Secret(started["token"]!.GetValue<string>()),
                started["friendlyName"]!.GetValue<string>(),
                cwd,
                started["agentIdentity"]!.GetValue<string>()
            );
        }
        await SeedAsync(scenario, driver);
        var name = scenario["name"]!.GetValue<string>();
        var steps = scenario["steps"]!.AsArray();
        for (var i = 0; i < steps.Count; i++)
        {
            var step = steps[i]!;
            var op = step["op"]!.GetValue<string>();
            var where = $"{name} step {i} ({op})";
            await StepAsync(op, step, where, driver);
        }
    }

    [UnsupportedOSPlatform("windows")]
    private static void MakeBin(JsonNode scenario, string cwd)
    {
        if (scenario["bin"] is not JsonObject bin)
            return;
        var dir = Directory.CreateDirectory(Path.Combine(cwd, "bin")).FullName;
        foreach (var (name, target) in bin)
        {
            var path = Path.Combine(dir, name);
            if (target!.GetValue<string>() is { Length: > 0 } link)
            {
                File.CreateSymbolicLink(path, Path.Combine(dir, link));
                continue;
            }
            File.WriteAllText(path, "#!/bin/sh\nexit 0\n");
            File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
    }

    private static async Task SeedAsync(JsonNode scenario, IWsDriver driver)
    {
        var binding = driver.Binding;
        foreach (var seed in scenario["seed"]?["userMessages"]?.AsArray() ?? new JsonArray())
        {
            var session = binding.Sessions[seed!["session"]!.GetValue<string>()];
            var open = await driver.OpenAsync("seed", binding.Text("@@local-origin@@"), $"token={Uri.EscapeDataString(session.Token.Reveal())}", null);
            Assert.Equal(101, open.Status);
            await driver.SendAsync("seed", Frame(new JsonObject { ["type"] = "connect", ["sessionId"] = session.Id, ["token"] = session.Token.Reveal(), ["protocolVersion"] = 1 }));
            Assert.NotNull(await driver.NextAsync("seed", FrameWait));
            var body = binding.Text(seed["body"]!.GetValue<string>(), jsonString: true);
            for (var at = 0; at < seed["count"]!.GetValue<int>(); at++)
            {
                await driver.SendAsync(
                    "seed",
                    Frame(new JsonObject
                    {
                        ["type"] = "user-message",
                        ["sessionId"] = session.Id,
                        ["protocolVersion"] = 1,
                        ["token"] = session.Token.Reveal(),
                        ["messageId"] = $"{seed["idPrefix"]!.GetValue<string>()}-{at}",
                        ["body"] = body,
                    })
                );
                Assert.NotNull(await driver.NextAsync("seed", FrameWait));
            }
            await driver.CloseAsync("seed");
        }
    }

    private static void BindStarted(WsBinding binding, string name, string cwd, string answer)
    {
        var started = JsonNode.Parse(answer)!;
        binding.Sessions[name] = new BoundSession(
            started["sessionId"]!.GetValue<string>(),
            new Secret(started["token"]!.GetValue<string>()),
            started["friendlyName"]!.GetValue<string>(),
            cwd,
            started["agentIdentity"]!.GetValue<string>()
        );
    }

    private static string Frame(JsonObject frame) => frame.ToJsonString();

    private static Dictionary<string, string> Owner(WsBinding binding, bool json)
    {
        var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase) { ["X-Dg-Owner-Token"] = binding.Owner };
        if (json)
            headers["Content-Type"] = "application/json";
        return headers;
    }

    private static async Task StepAsync(string op, JsonNode step, string where, IWsDriver driver)
    {
        var binding = driver.Binding;
        switch (op)
        {
            case "open" when step["kind"]?.GetValue<string>() == "cli":
            {
                var origin = step["origin"] is { } cliOrigin ? binding.Text(cliOrigin.GetValue<string>()) : null;
                var sessionId = step["sessionId"] is { } literalId ? binding.Text(literalId.GetValue<string>()) : step["session"] is { } named ? binding.Sessions[named.GetValue<string>()].Id : null;
                string? secret = null;
                if (step["token"] is { } cliToken)
                    secret = cliToken["literal"] is { } cliLiteral ? binding.Text(cliLiteral.GetValue<string>()) : binding.Sessions[cliToken["session"]!.GetValue<string>()].Token.Reveal();
                var extra = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                foreach (var (key, value) in step["headers"]?.AsObject() ?? new JsonObject())
                    extra[key] = binding.Text(value!.GetValue<string>());
                var answer = await driver.OpenCliAsync(step["socket"]!.GetValue<string>(), origin, sessionId, secret, extra);
                CheckAnswer(where, step["expect"]!, answer, binding);
                break;
            }
            case "open":
            {
                var origin = step["origin"] is { } o ? binding.Text(o.GetValue<string>()) : null;
                string query = "";
                string? bearer = null;
                if (step["token"] is { } token)
                {
                    var value = token["literal"] is { } literal ? binding.Text(literal.GetValue<string>()) : binding.Sessions[token["session"]!.GetValue<string>()].Token.Reveal();
                    if (token["via"]!.GetValue<string>() == "bearer")
                        bearer = value;
                    else
                        query = $"token={Uri.EscapeDataString(value)}";
                }
                var answer = await driver.OpenAsync(step["socket"]!.GetValue<string>(), origin, query, bearer);
                CheckAnswer(where, step["expect"]!, answer, binding);
                break;
            }
            case "http":
            {
                var request = step["request"]!;
                var headers = Owner(binding, json: false);
                foreach (var (key, value) in request["headers"]?.AsObject() ?? new JsonObject())
                    headers[key] = binding.Text(value!.GetValue<string>());
                var body = request["body"] is { } text ? binding.Text(text.GetValue<string>(), jsonString: true) : null;
                var bind = step["bindSession"]?.GetValue<string>();
                if (bind is not null)
                    Directory.CreateDirectory(JsonNode.Parse(body!)!["cwd"]!.GetValue<string>());
                var answer = await driver.HttpAsync(request["method"]!.GetValue<string>(), binding.Text(request["path"]!.GetValue<string>()), headers, body);
                if (bind is not null)
                    BindStarted(binding, bind, JsonNode.Parse(body!)!["cwd"]!.GetValue<string>(), answer.Text);
                CheckAnswer(where, step["expect"]!, answer, binding);
                break;
            }
            case "send":
            {
                var text = step["frame"] is { } frame ? binding.Resolve(frame)!.ToJsonString() : binding.Text(step["text"]!.GetValue<string>(), jsonString: true);
                await driver.SendAsync(step["socket"]!.GetValue<string>(), text);
                break;
            }
            case "expect":
            {
                var raw = await driver.NextAsync(step["socket"]!.GetValue<string>(), FrameWait);
                Assert.True(raw is not null, $"{where}: no frame within {FrameWait.TotalMilliseconds} ms");
                var actual = JsonNode.Parse(raw!);
                if (actual?["type"]?.GetValue<string>() == "cli-recv-result" && actual["message"]?["claimId"]?.GetValue<string>() is { } claimId)
                    binding.Claims[step["socket"]!.GetValue<string>()] = claimId;
                if (actual?["type"]?.GetValue<string>() == "overwatch-open" && actual["requestId"]?.GetValue<string>() is { } requestId)
                    binding.Requests[step["socket"]!.GetValue<string>()] = requestId;
                var problem = WsTranscripts.Mismatch(binding.Resolve(step["frame"]), actual);
                Assert.True(problem is null, $"{where}: {problem}");
                break;
            }
            case "expectNone":
            {
                var raw = await driver.NextAsync(step["socket"]!.GetValue<string>(), Quiet);
                Assert.True(raw is null, $"{where}: got {raw}");
                break;
            }
            case "expectClose":
            {
                var closed = await driver.ClosedAsync(step["socket"]!.GetValue<string>(), FrameWait);
                Assert.True(closed is not null, $"{where}: the socket stayed open");
                Assert.True(closed!.Value.Code == step["code"]!.GetValue<int>(), $"{where}: close code {closed.Value.Code}, wanted {step["code"]}");
                if (step["reason"] is { } reason)
                    Assert.Equal(reason.GetValue<string>(), closed.Value.Reason);
                break;
            }
            case "advance":
                await driver.AdvanceAsync(step["ms"]!.GetValue<int>());
                break;
            case "config":
                ConfigStep(step, where, driver);
                break;
            case "sigterm":
                await driver.SigtermAsync();
                break;
            case "close":
                await driver.CloseAsync(step["socket"]!.GetValue<string>());
                break;
            case "drain":
                for (var at = 0; at < step["count"]!.GetValue<int>(); at++)
                    Assert.True(await driver.NextAsync(step["socket"]!.GetValue<string>(), FrameWait) is not null, $"{where}: frame {at + 1} did not come");
                break;
            case "repeat":
                var count = step["count"]!.GetValue<int>();
                var rounds = step["steps"]!.ToJsonString();
                for (var round = 0; round < count; round++)
                {
                    var steps = JsonNode.Parse(rounds.Replace("@@n@@", round.ToString(System.Globalization.CultureInfo.InvariantCulture), StringComparison.Ordinal))!.AsArray();
                    foreach (var inner in steps)
                        await StepAsync(inner!["op"]!.GetValue<string>(), inner, $"{where} round {round}", driver);
                }
                break;
            default:
                throw new InvalidOperationException($"{where}: unknown op {op}");
        }
    }

    private static void ConfigStep(JsonNode step, string where, IWsDriver driver)
    {
        var binding = driver.Binding;
        if (step["set"] is JsonObject set)
        {
            var current = File.Exists(driver.ConfigPath) ? JsonNode.Parse(File.ReadAllText(driver.ConfigPath)) as JsonObject ?? new JsonObject() : new JsonObject();
            foreach (var (key, value) in set)
            {
                if (value is null)
                    current.Remove(key);
                else
                    current[key] = binding.Resolve(value);
            }
            Directory.CreateDirectory(Path.GetDirectoryName(driver.ConfigPath)!);
            File.WriteAllText(driver.ConfigPath, current.ToJsonString());
        }
        if (step["expect"] is not JsonObject expect)
            return;
        foreach (var (key, value) in expect)
        {
            var wanted = binding.Resolve(value);
            string? problem = null;
            for (var attempt = 0; attempt < 50; attempt++)
            {
                var config = File.Exists(driver.ConfigPath) ? JsonNode.Parse(File.ReadAllText(driver.ConfigPath)) as JsonObject ?? new JsonObject() : new JsonObject();
                problem = WsTranscripts.Mismatch(wanted, config[key]);
                if (problem is null)
                    break;
                Thread.Sleep(20);
            }
            Assert.True(problem is null, $"{where}: config {key}: {problem}");
        }
    }

    private static void CheckAnswer(string where, JsonNode expect, WsAnswer answer, WsBinding binding)
    {
        Assert.True(answer.Status == expect["status"]!.GetValue<int>(), $"{where}: status {answer.Status}, wanted {expect["status"]}; body {answer.Text}");
        if (expect["text"] is { } text)
            Assert.Equal(binding.Text(text.GetValue<string>()), answer.Text);
        if (expect["json"] is { } json)
        {
            var problem = WsTranscripts.Mismatch(binding.Resolve(json), JsonNode.Parse(answer.Text));
            Assert.True(problem is null, $"{where}: {problem}");
        }
        if (expect["nosniff"] is { } nosniff)
            Assert.True(answer.NoSniff == nosniff.GetValue<bool>(), $"{where}: nosniff is {answer.NoSniff}");
    }

    public static string Utf8(ReadOnlyMemory<byte> bytes) => Encoding.UTF8.GetString(bytes.Span);
}
