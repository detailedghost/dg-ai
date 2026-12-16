using System.Globalization;
using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using System.Text.Json.Nodes;
using System.Text.RegularExpressions;
using Dg.Core.Credentials;

namespace Dg.Daemon.Tests.Rig;

internal sealed record BoundSession(string Id, Secret Token, string FriendlyName, string Cwd, string AgentIdentity);

internal sealed partial class WsBinding(int port, string owner, string cwd, string daemonId)
{
    public const int GroupLabelLength = 33;

    public Dictionary<string, BoundSession> Sessions { get; } = new(StringComparer.Ordinal);

    public Dictionary<string, string> Claims { get; } = new(StringComparer.Ordinal);

    public Dictionary<string, string> Requests { get; } = new(StringComparer.Ordinal);

    public int Port => port;

    public string Owner => owner;

    public string Cwd => cwd;

    public string Text(string text, bool jsonString = false)
    {
        string Value(string raw) => jsonString ? JsonEncodedText.Encode(raw).ToString() : raw;
        var result = text
            .Replace("@@port@@", port.ToString(CultureInfo.InvariantCulture), StringComparison.Ordinal)
            .Replace("@@host@@", $"127.0.0.1:{port}", StringComparison.Ordinal)
            .Replace("@@local-origin@@", $"http://127.0.0.1:{port}", StringComparison.Ordinal)
            .Replace("@@extension-origin@@", Value(HttpFixtureRunner.ExtensionOrigin()), StringComparison.Ordinal)
            .Replace("@@owner-token@@", Value(owner), StringComparison.Ordinal)
            .Replace("@@cwd@@", Value(cwd), StringComparison.Ordinal)
            .Replace("@@daemon-id@@", Value(daemonId), StringComparison.Ordinal);
        foreach (var (name, session) in Sessions)
        {
            result = result
                .Replace($"@@id:{name}@@", Value(session.Id), StringComparison.Ordinal)
                .Replace($"@@token:{name}@@", Value(session.Token.Reveal()), StringComparison.Ordinal)
                .Replace($"@@friendly-name:{name}@@", Value(session.FriendlyName), StringComparison.Ordinal)
                .Replace($"@@group-key:{name}@@", Value(GroupKey(session.Cwd, session.AgentIdentity)), StringComparison.Ordinal)
                .Replace($"@@group-label:{name}@@", Value(GroupLabel(session.Cwd, session.FriendlyName)), StringComparison.Ordinal);
        }
        foreach (var (socket, claimId) in Claims)
            result = result.Replace($"@@claim:{socket}@@", Value(claimId), StringComparison.Ordinal);
        foreach (var (socket, requestId) in Requests)
            result = result.Replace($"@@request:{socket}@@", Value(requestId), StringComparison.Ordinal);
        return RepeatPattern().Replace(result, match => string.Concat(Enumerable.Repeat(match.Groups[2].Value, int.Parse(match.Groups[1].Value, CultureInfo.InvariantCulture))));
    }

    public JsonNode? Resolve(JsonNode? node) =>
        node switch
        {
            null => null,
            JsonObject obj => new JsonObject(obj.Select(pair => KeyValuePair.Create(pair.Key, Resolve(pair.Value)))),
            JsonArray array => new JsonArray([.. array.Select(Resolve)]),
            JsonValue value when value.TryGetValue<string>(out var text) => text == "@@port@@" ? JsonValue.Create(port) : JsonValue.Create(Text(text)),
            _ => node.DeepClone(),
        };

    public static string RealPath(string cwd)
    {
        try
        {
            return Directory.ResolveLinkTarget(cwd, returnFinalTarget: true)?.FullName ?? Path.GetFullPath(cwd);
        }
        catch (IOException)
        {
            return cwd;
        }
    }

    public static string GroupKey(string cwd, string identity) =>
        Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes($"{RealPath(cwd)}\0{identity}")))[..16];

    public static string GroupLabel(string cwd, string friendlyName)
    {
        var label = $"{friendlyName} · {Path.GetFileName(RealPath(cwd))}";
        return label.Length > GroupLabelLength ? label[..GroupLabelLength] : label;
    }

    [GeneratedRegex(@"@@repeat:(\d+):([^@]*)@@")]
    private static partial Regex RepeatPattern();
}

internal static partial class WsTranscripts
{
    public static readonly string[] Files = ["upgrade", "handshake", "link", "frames", "events", "limits"];

    public static JsonElement Load(string name) =>
        JsonDocument.Parse(File.ReadAllBytes(RepoPaths.Combine("pkg", "common", "fixtures", "daemon", "ws", name))).RootElement.Clone();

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

    public static string? Mismatch(JsonNode? expected, JsonNode? actual, string path = "frame")
    {
        switch (expected)
        {
            case null:
                return actual is null ? null : $"{path}: expected null got {Clip(actual)}";
            case JsonObject want:
            {
                if (actual is not JsonObject have)
                    return $"{path}: expected an object got {Clip(actual)}";
                var wantKeys = want.Select(pair => pair.Key).Order(StringComparer.Ordinal).ToList();
                var haveKeys = have.Select(pair => pair.Key).Order(StringComparer.Ordinal).ToList();
                if (!wantKeys.SequenceEqual(haveKeys))
                    return $"{path}: keys {string.Join(',', haveKeys)} differ from {string.Join(',', wantKeys)}";
                foreach (var key in wantKeys)
                {
                    if (Mismatch(want[key], have[key], $"{path}.{key}") is { } problem)
                        return problem;
                }
                return null;
            }
            case JsonArray wantItems:
            {
                if (actual is not JsonArray haveItems || haveItems.Count != wantItems.Count)
                    return $"{path}: expected an array of {wantItems.Count} got {Clip(actual)}";
                for (var i = 0; i < wantItems.Count; i++)
                {
                    if (Mismatch(wantItems[i], haveItems[i], $"{path}[{i}]") is { } problem)
                        return problem;
                }
                return null;
            }
            case JsonValue value when value.TryGetValue<string>(out var text):
                if (text == "@@claim-id@@")
                    return actual is JsonValue claim && claim.TryGetValue<string>(out var claimed) && claimed.Length > 0 ? null : $"{path}: {Clip(actual)} is not a claim id";
                if (text == "@@uuid@@")
                    return actual is JsonValue id && id.TryGetValue<string>(out var uuid) && Guid.TryParse(uuid, out _) ? null : $"{path}: {Clip(actual)} is not a uuid";
                if (text == "@@seq@@")
                    return actual is JsonValue seq && seq.TryGetValue<double>(out var number) && number >= 1 && number == Math.Floor(number) ? null : $"{path}: {Clip(actual)} is not a sequence number";
                if (text == "@@time@@")
                    return actual is JsonValue time && time.TryGetValue<string>(out var stamp) && TimePattern().IsMatch(stamp) ? null : $"{path}: {Clip(actual)} is not an ISO time";
                return actual is JsonValue got && got.TryGetValue<string>(out var seen) && seen == text ? null : $"{path}: expected {Clip(expected)} got {Clip(actual)}";
            default:
                return JsonNode.DeepEquals(expected, actual) || NumbersEqual(expected, actual) ? null : $"{path}: expected {Clip(expected)} got {Clip(actual)}";
        }
    }

    private static bool NumbersEqual(JsonNode? left, JsonNode? right) =>
        left is JsonValue a && right is JsonValue b && a.TryGetValue<double>(out var x) && b.TryGetValue<double>(out var y) && x == y;

    private static string Clip(JsonNode? node)
    {
        var text = node?.ToJsonString() ?? "null";
        return text.Length > 200 ? $"{text[..200]}... ({text.Length} chars)" : text;
    }

    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$")]
    private static partial Regex TimePattern();
}
