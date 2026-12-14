using Dg.Core.Json;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Wire;

internal static class PwExtFixtures
{
    public static readonly string[] PwExtFiles = ["constants", "keys", "predicates", "requests", "sites", "steps"];

    public static readonly string[] RelayFiles = ["pw-ext-frames"];

    public static readonly string[] RequiredEdges =
    [
        "integer-like-keys-before-unknown-key",
        "duplicate-key-first-position-last-value",
        "null-is-not-absent",
        "number-1e400",
        "number-2-pow-53",
        "number-1-point-0",
        "byte-limit-at",
        "byte-limit-one-over",
        "lone-surrogate-three-bytes",
        "pattern-final-line-feed",
        "arabic-indic-digits",
        "u-feff",
        "u-0085",
    ];

    public static readonly string[] PwExtModules = ["input", "navigation", "page", "pointer", "storage"];

    private static readonly Dictionary<string, IReadOnlyList<WireRow>> Cache = [];

    public static bool Exists(string dir, string file) =>
        File.Exists(RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "wire", dir, $"{file}.json"));

    public static IReadOnlyList<WireRow> Rows(string dir, string file)
    {
        lock (Cache)
        {
            var key = $"{dir}/{file}";
            if (!Cache.TryGetValue(key, out var rows))
            {
                rows = Exists(dir, file)
                    ? [.. FixtureJson.Load("wire", dir, $"{file}.json").List("rows").Select(row => new WireRow(key, row))]
                    : [];
                Cache[key] = rows;
            }
            return rows;
        }
    }

    public static IReadOnlyList<WireRow> AllPwExt() => [.. PwExtFiles.SelectMany(file => Rows("pw-ext", file))];

    public static IReadOnlyList<WireRow> AllRelay() => [.. RelayFiles.SelectMany(file => Rows("relay", file))];

    public static TheoryData<string, string> Names(string dir, string[] files, Func<WireRow, bool> where)
    {
        var data = new TheoryData<string, string>();
        foreach (var row in files.SelectMany(file => Rows(dir, file)).Where(where))
            data.Add(row.File, row.Name);
        return data;
    }

    public static WireRow Row(string dir, string key, string name) =>
        Rows(dir, key[(dir.Length + 1)..]).Single(row => row.Name == name);

    public static IReadOnlyList<string> Edges(WireRow row) =>
        row.Json.TryGetProperty("edge", out var tags) && tags is { Kind: JsKind.Array }
            ? [.. tags.Items.Select(tag => tag.AsString())]
            : [];

    public static byte[] InputBytes(WireRow row) => System.Text.Encoding.UTF8.GetBytes(row.InputText());
}
