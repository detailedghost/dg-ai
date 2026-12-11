using System.Text;
using System.Text.Json;
using Dg.Core.Json;

namespace Dg.Daemon.Tests.Wire;

internal sealed class WireRow(string file, JsValue json)
{
    public string File { get; } = file;

    public JsValue Json { get; } = json;

    public string Name => Json.Text("name");

    public IReadOnlyList<string> Exports => [.. Json.List("exports").Select(item => item.AsString())];

    public string Primary => Exports[0];

    public string? TextOf(string name) => Json.TextOrNull(name);

    public string? Path => Json.TextOrNull("path");

    public bool Valid => Json.Flag("valid");

    public string? Error => Json.TextOrNull("error");

    public string? Category => Json.TextOrNull("category");

    public string? Type => Json.TextOrNull("type");

    public string? Direction => Json.TextOrNull("direction");

    public bool ParseFails => Json.TextOrNull("parse") == "fail";

    public bool Absent => Json.TryGetProperty("absent", out var flag) && flag is { Kind: JsKind.Boolean } && flag.AsBoolean();

    public JsValue? Result => Json.TryGetProperty("result", out var result) ? result : null;

    public IReadOnlyList<string> Secrets =>
        Json.TryGetProperty("secrets", out var list) && list is { Kind: JsKind.Array }
            ? [.. list.Items.Select(item => item.AsString())]
            : [];

    public string InputText()
    {
        var text = Json.Text("input");
        if (!Json.TryGetProperty("pad", out var pad) || pad is not { Kind: JsKind.Object })
            return text;
        var unit = pad.Text("unit");
        var count = (int)pad.Long("count");
        return text.Replace("@@PAD@@", string.Concat(Enumerable.Repeat(unit, count)), StringComparison.Ordinal);
    }

    public JsValue? Parsed() =>
        JsJson.TryParse(Encoding.UTF8.GetBytes(InputText()), out var value) ? value : null;

    public override string ToString() => $"{File}/{Name}";
}

internal static class WireFixtures
{
    public static readonly string[] RowFiles =
    [
        "assert",
        "chat-format",
        "credentials-format",
        "frames",
        "proto-format",
        "pw-ext-credential-format",
        "session-connect",
    ];

    private static readonly Dictionary<string, IReadOnlyList<WireRow>> Cache = [];

    public static JsValue Manifest { get; } = FixtureJson.Load("wire", "chat", "manifest.json");

    public static IReadOnlyList<WireRow> Rows(string file)
    {
        lock (Cache)
        {
            if (!Cache.TryGetValue(file, out var rows))
            {
                rows = [.. FixtureJson.Load("wire", "chat", $"{file}.json").List("rows").Select(row => new WireRow(file, row))];
                Cache[file] = rows;
            }
            return rows;
        }
    }

    public static IReadOnlyList<WireRow> AllRows() => [.. RowFiles.SelectMany(Rows)];

    public static WireRow Row(string file, string name) => Rows(file).Single(row => row.Name == name);

    public static TheoryData<string, string> Names(Func<WireRow, bool> where)
    {
        var data = new TheoryData<string, string>();
        foreach (var row in RowFiles.SelectMany(Rows).Where(where))
            data.Add(row.File, row.Name);
        return data;
    }

    public static JsValue Build(Action<Utf8JsonWriter> write)
    {
        using var stream = new MemoryStream();
        using (var writer = new Utf8JsonWriter(stream))
            write(writer);
        return JsJson.Parse(stream.ToArray());
    }

    public static bool Same(JsValue left, JsValue right)
    {
        if (left.Kind != right.Kind)
            return false;
        switch (left.Kind)
        {
            case JsKind.Null:
                return true;
            case JsKind.Boolean:
                return left.AsBoolean() == right.AsBoolean();
            case JsKind.Number:
                return left.AsNumber().Equals(right.AsNumber());
            case JsKind.String:
                return string.Equals(left.AsString(), right.AsString(), StringComparison.Ordinal);
            case JsKind.Array:
                return left.Items.Count == right.Items.Count && left.Items.Zip(right.Items).All(pair => Same(pair.First, pair.Second));
            default:
                return left.Properties.Count == right.Properties.Count
                    && left.Properties.All(property =>
                        right.TryGetProperty(property.Key, out var other) && other is not null && Same(property.Value, other));
        }
    }

    public static string Text(JsValue value) => Encoding.UTF8.GetString(JsJson.Stringify(value));
}
