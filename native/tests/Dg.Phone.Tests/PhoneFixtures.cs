using System.Text.Json;

namespace Dg.Phone.Tests;

internal static class PhoneFixtures
{
    private static readonly string Root = FindRoot();

    public static JsonDocument Load(string name) =>
        JsonDocument.Parse(File.ReadAllText(Path.Combine(Root, name)));

    public static TheoryData<string> RowNames(string file, string array, string key = "name")
    {
        using var document = Load(file);
        var names = new TheoryData<string>();
        foreach (var row in document.RootElement.GetProperty(array).EnumerateArray())
            names.Add(row.Text(key));
        return names;
    }

    public static JsonElement Row(string file, string array, string name, string key = "name")
    {
        using var document = Load(file);
        foreach (var row in document.RootElement.GetProperty(array).EnumerateArray())
        {
            if (row.Text(key) == name)
                return row.Clone();
        }
        throw new KeyNotFoundException($"{file} has no row with {key} {name}");
    }

    public static byte[] Bytes(this JsonElement element, string property) =>
        Convert.FromHexString(element.GetProperty(property).GetString()!);

    public static string Text(this JsonElement element, string property) =>
        element.GetProperty(property).GetString()!;

    private static string FindRoot()
    {
        for (
            var dir = new DirectoryInfo(AppContext.BaseDirectory);
            dir is not null;
            dir = dir.Parent
        )
        {
            var candidate = Path.Combine(dir.FullName, "pkg", "common", "fixtures", "phone");
            if (Directory.Exists(candidate))
                return candidate;
        }
        throw new DirectoryNotFoundException(
            "pkg/common/fixtures/phone not found above the test assembly"
        );
    }
}
