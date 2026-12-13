using System.Text.Json;

namespace Dg.Daemon.Tests.Rig;

internal static class CliTranscripts
{
    public static readonly string[] Files = ["upgrade", "recv", "send", "publish", "presence", "invalid"];

    public static JsonElement Load(string name) =>
        JsonDocument.Parse(File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "cli", name))).RootElement.Clone();

    public static IReadOnlyList<(string File, JsonElement Scenario)> Scenarios() =>
        [.. Files.SelectMany(file => Load($"{file}.json").GetProperty("scenarios").EnumerateArray().Select(scenario => (file, scenario)))];

    public static TheoryData<string, string> Names()
    {
        var data = new TheoryData<string, string>();
        foreach (var (file, scenario) in Scenarios())
            data.Add(file, scenario.GetProperty("name").GetString()!);
        return data;
    }

    public static JsonElement Find(string file, string name) =>
        Load($"{file}.json").GetProperty("scenarios").EnumerateArray().Single(scenario => scenario.GetProperty("name").GetString() == name);
}
