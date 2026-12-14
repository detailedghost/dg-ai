using System.Text.Json;

namespace Dg.Daemon.Tests.Rig;

internal static class OverwatchTranscripts
{
    public static readonly string[] Required =
    [
        "set-broadcasts-state-to-extension",
        "set-then-result-carries-fresh-board",
        "remove-lane",
        "merged-today",
        "launch-times",
        "snapshot-empty-board",
        "open-ok",
        "open-no-extension",
        "open-no-answer-times-out",
        "open-result-from-page-refused",
        "lane-cap-100",
        "http-board-get",
        "http-action-success",
        "http-action-unknown-lane",
        "http-foreign-host",
        "http-foreign-origin",
    ];

    private static string Folder => RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "overwatch");

    public static IReadOnlyList<string> Files =>
        Directory.Exists(Folder)
            ? [.. Directory.EnumerateFiles(Folder, "*.json").Select(Path.GetFileName).Where(name => name != "manifest.json").Order(StringComparer.Ordinal)!]
            : [];

    public static JsonElement Load(string name) => JsonDocument.Parse(File.ReadAllBytes(Path.Combine(Folder, name))).RootElement.Clone();

    public static IReadOnlyList<(string File, JsonElement Scenario)> Scenarios() =>
        [.. Files.SelectMany(file => Load(file).GetProperty("scenarios").EnumerateArray().Select(scenario => (file, scenario)))];

    public static TheoryData<string, string> Names()
    {
        var data = new TheoryData<string, string>();
        foreach (var (file, scenario) in Scenarios())
            data.Add(file, scenario.GetProperty("name").GetString()!);
        if (data.Count == 0)
            data.Add("missing", "no overwatch transcript on disk");
        return data;
    }

    public static JsonElement Find(string file, string name) =>
        Load(file).GetProperty("scenarios").EnumerateArray().Single(scenario => scenario.GetProperty("name").GetString() == name);
}
