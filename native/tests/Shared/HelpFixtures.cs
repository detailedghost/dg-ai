using System.Text.Json;

namespace Dg.Tests.Shared;

internal sealed record HelpCase(
    string Name,
    string[] Argv,
    int? StdoutColumns,
    int? StderrColumns,
    string Stdout,
    string Stderr,
    int Exit
);

internal static class HelpFixtures
{
    private static readonly string[] Reserved = ["manifest.json", "parse.json"];

    public static string Folder => FindFolder("daemon");

    public static IReadOnlyList<HelpCase> All(string family = "daemon") =>
        Directory.Exists(FindFolder(family))
            ? [.. Files(family).SelectMany(file => Read(file).GetProperty("cases").EnumerateArray().Select(ToCase))]
            : [];

    public static IReadOnlyList<JsonElement> ParseGoldens()
    {
        var file = Path.Combine(Folder, "parse.json");
        return File.Exists(file) ? [.. Read(file).GetProperty("cases").EnumerateArray().Select(item => item.Clone())] : [];
    }

    public static TheoryData<string> Names(string family = "daemon")
    {
        var data = new TheoryData<string>();
        foreach (var item in All(family))
            data.Add(item.Name);
        if (data.Count == 0)
            data.Add("no help fixture on disk");
        return data;
    }

    public static TheoryData<string> ParseNames()
    {
        var data = new TheoryData<string>();
        foreach (var item in ParseGoldens())
            data.Add(item.GetProperty("name").GetString()!);
        if (data.Count == 0)
            data.Add("no parse golden on disk");
        return data;
    }

    private static IEnumerable<string> Files(string family) =>
        Directory
            .EnumerateFiles(FindFolder(family), "*.json")
            .Where(file => !Reserved.Contains(Path.GetFileName(file)))
            .Order(StringComparer.Ordinal);

    private static JsonElement Read(string file) => JsonDocument.Parse(File.ReadAllBytes(file)).RootElement.Clone();

    private static HelpCase ToCase(JsonElement item) =>
        new(
            item.GetProperty("name").GetString()!,
            [.. item.GetProperty("argv").EnumerateArray().Select(value => value.GetString()!)],
            Columns(item, "stdoutColumns"),
            Columns(item, "stderrColumns"),
            item.GetProperty("stdout").GetString()!,
            item.GetProperty("stderr").GetString()!,
            item.GetProperty("exit").GetInt32()
        );

    private static int? Columns(JsonElement item, string name) =>
        item.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.Number ? value.GetInt32() : null;

    private static string FindFolder(string family)
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "pkg", "common", "fixtures", family, "help");
            if (Directory.Exists(candidate))
                return candidate;
        }
        return Path.Combine(AppContext.BaseDirectory, "no-fixtures", family);
    }
}
