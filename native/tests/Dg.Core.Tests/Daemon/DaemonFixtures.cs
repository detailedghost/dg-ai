using System.Text.Json;

namespace Dg.Core.Tests.Daemon;

internal static class DaemonFixtures
{
    private static readonly string Root = FindRoot();

    public static JsonDocument Load(string file) =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(Root, file)));

    public static TheoryData<string> RowNames(string file, string array = "rows", Func<JsonElement, bool>? where = null)
    {
        using var document = Load(file);
        var names = new TheoryData<string>();
        foreach (var row in Rows(document.RootElement, array))
        {
            if (where is null || where(row))
                names.Add(row.GetProperty("name").GetString()!);
        }
        return names;
    }

    public static JsonElement Row(string file, string name, string array = "rows")
    {
        using var document = Load(file);
        foreach (var row in Rows(document.RootElement, array))
        {
            if (row.GetProperty("name").GetString() == name)
                return row.Clone();
        }
        throw new KeyNotFoundException($"{file} has no row named {name}");
    }

    public static string? Text(this JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind != JsonValueKind.Null
            ? value.GetString()
            : null;

    public static bool Flag(this JsonElement element, string property) =>
        element.TryGetProperty(property, out var value) && value.ValueKind == JsonValueKind.True;

    private static JsonElement.ArrayEnumerator Rows(JsonElement root, string array) =>
        root.GetProperty(array).EnumerateArray();

    private static string FindRoot()
    {
        for (var dir = new DirectoryInfo(AppContext.BaseDirectory); dir is not null; dir = dir.Parent)
        {
            var candidate = Path.Combine(dir.FullName, "pkg", "common", "fixtures", "daemon");
            if (Directory.Exists(candidate))
                return candidate;
        }
        throw new DirectoryNotFoundException("pkg/common/fixtures/daemon not found above the test assembly");
    }
}
