using System.Runtime.Versioning;
using System.Text.Json;
using System.Text.Json.Nodes;

namespace Dg.Daemon.Tests.Dispatch;

[UnsupportedOSPlatform("windows")]
public sealed class DispatchFixtureReplayTests
{
    private static readonly Lock EnvironmentGate = new();

    private static string Folder => RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "dispatch");

    private static IReadOnlyList<JsonElement> Cases() =>
        Directory.Exists(Folder)
            ? [.. Directory.EnumerateFiles(Folder, "*.json").Where(file => Path.GetFileName(file) != "manifest.json").Order(StringComparer.Ordinal).SelectMany(file => JsonDocument.Parse(File.ReadAllBytes(file)).RootElement.Clone().TryGetProperty("cases", out var cases) ? cases.EnumerateArray().Select(item => item.Clone()) : [])]
            : [];

    public static TheoryData<string> Names()
    {
        var data = new TheoryData<string>();
        foreach (var item in Cases())
            data.Add(item.GetProperty("name").GetString()!);
        if (data.Count == 0)
            data.Add("no dispatch fixture on disk");
        return data;
    }

    [Fact]
    public void Fixtures_HoldAtLeastOneCaseWithAnUnsetHostVariable()
    {
        var cases = Cases();

        Assert.NotEmpty(cases);
        Assert.Contains(cases, item => item.GetProperty("expect").GetProperty("env").EnumerateObject().Any(property => property.Value.ValueKind == JsonValueKind.Null));
    }

    [Theory]
    [MemberData(nameof(Names))]
    public async Task Invoke_FixtureCase_StartsTheChildWithTheBunArgvAndEnvironment(string name)
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs POSIX executables");
        var item = Cases().Single(candidate => candidate.GetProperty("name").GetString() == name);
        using var rig = new DispatchRig();
        var home = Environment.GetEnvironmentVariable("HOME") ?? "";
        string Resolve(string text) => text.Replace("@@bin@@", rig.Bin, StringComparison.Ordinal).Replace("@@home@@", home, StringComparison.Ordinal).Replace("@@cwd@@", rig.Cwd, StringComparison.Ordinal);
        if (item.GetProperty("child").GetString() == "argv-probe")
            rig.Script("dg-argv-probe", "printf '%s\\n' \"$@\"");
        var host = item.GetProperty("hostEnv").EnumerateObject().ToDictionary(property => property.Name, property => property.Value.GetString() is { } value ? Resolve(value) : null);
        var saved = host.Keys.ToDictionary(key => key, Environment.GetEnvironmentVariable);
        var expected = item.GetProperty("expect");
        lock (EnvironmentGate)
        {
            try
            {
                foreach (var (key, value) in host)
                    Environment.SetEnvironmentVariable(key, value);
                rig.Publish(JsonNode.Parse(Resolve(item.GetProperty("manifest")[0].GetRawText()))!.AsObject());
                rig.Invoke(item.GetProperty("label").GetString()!, JsonNode.Parse(Resolve(item.GetProperty("params").GetRawText()))!.AsObject());
                rig.Pump();
            }
            finally
            {
                foreach (var (key, value) in saved)
                    Environment.SetEnvironmentVariable(key, value);
            }
        }

        var result = await rig.ResultAsync();

        var start = Assert.Single(rig.Starts).Start;
        Assert.Equal(expected.GetProperty("argv").EnumerateArray().Select(element => Resolve(element.GetString()!)), new[] { start.Program }.Concat(start.Arguments));
        foreach (var property in expected.GetProperty("env").EnumerateObject())
        {
            var found = start.Environment is { } environment && environment.TryGetValue(property.Name, out var value) ? value : null;
            Assert.Equal(property.Value.ValueKind == JsonValueKind.Null ? null : Resolve(property.Value.GetString()!), found);
        }
        var want = expected.GetProperty("result");
        Assert.Equal(want.GetProperty("ok").GetBoolean(), result.GetProperty("ok").GetBoolean());
        if (want.TryGetProperty("output", out var output))
            Assert.Equal(Resolve(output.GetString()!), ChildEnvironmentOutput.WithoutPlatformAdditions(result.GetProperty("output").GetString()!));
    }
}
