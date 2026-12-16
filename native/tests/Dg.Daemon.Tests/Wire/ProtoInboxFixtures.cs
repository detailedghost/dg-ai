using Dg.Core.Json;
using Dg.Daemon.Tests.Rig;

namespace Dg.Daemon.Tests.Wire;

internal static class ProtoInboxFixtures
{
    public static readonly string[] Areas = ["proto", "inbox"];

    public static readonly string[] RequiredEdges =
    [
        "identifier-at-128",
        "identifier-over-128",
        "final-line-feed",
        "non-ascii-digit",
        "preview-at-600000",
        "preview-over-600000",
        "timeout-ms-0",
        "timeout-ms-minus-1",
        "timeout-ms-over-max",
        "timeout-ms-1e400",
        "timeout-ms-string",
        "integer-1-point-0",
        "integer-1-point-5",
        "inbox-response-at-786432",
        "inbox-response-over-786432",
        "duplicate-key",
        "lone-surrogate",
        "white-space",
        "url-fragment",
        "url-uppercase-host",
        "url-default-port",
        "url-ipv6-host",
        "url-percent-encoded-path",
        "url-non-http-scheme",
    ];

    public const string TwoErrorsEdge = "two-errors";

    private static readonly Dictionary<string, IReadOnlyList<WireRow>> Cache = [];

    private static string Directory(string area) => RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "wire", area);

    public static bool ManifestExists(string area) => File.Exists(Path.Combine(Directory(area), "manifest.json"));

    public static JsValue Manifest(string area) => FixtureJson.Load("wire", area, "manifest.json");

    public static IReadOnlyList<string> Files(string area) =>
        System.IO.Directory.Exists(Directory(area))
            ? [
                .. System.IO.Directory
                    .GetFiles(Directory(area), "*.json")
                    .Select(Path.GetFileNameWithoutExtension)
                    .Where(name => name != "manifest")
                    .Order(StringComparer.Ordinal)!,
            ]
            : [];

    public static IReadOnlyList<WireRow> Rows(string area, string file)
    {
        lock (Cache)
        {
            var key = $"{area}/{file}";
            if (!Cache.TryGetValue(key, out var rows))
            {
                rows = [.. FixtureJson.Load("wire", area, $"{file}.json").List("rows").Select(row => new WireRow(key, row))];
                Cache[key] = rows;
            }
            return rows;
        }
    }

    public static IReadOnlyList<WireRow> AreaRows(string area) => [.. Files(area).SelectMany(file => Rows(area, file))];

    public static IReadOnlyList<WireRow> All() => [.. Areas.SelectMany(AreaRows)];

    public static WireRow Row(string key, string name) =>
        Rows(key[..key.IndexOf('/', StringComparison.Ordinal)], key[(key.IndexOf('/', StringComparison.Ordinal) + 1)..])
            .Single(row => row.Name == name);

    public static TheoryData<string, string> Names(Func<WireRow, bool> where)
    {
        var data = new TheoryData<string, string>();
        foreach (var row in All().Where(where))
            data.Add(row.File, row.Name);
        return data;
    }

    public static IReadOnlyList<string> Edges(WireRow row) =>
        row.Json.TryGetProperty("edge", out var tags) && tags is { Kind: JsKind.Array } ? [.. tags.Items.Select(tag => tag.AsString())] : [];

    public static string Quote(string value) => WireFixtures.Text(WireFixtures.Build(w => w.WriteStringValue(value)));

    public static byte[] InputBytes(WireRow row) => System.Text.Encoding.UTF8.GetBytes(row.InputText());
}
