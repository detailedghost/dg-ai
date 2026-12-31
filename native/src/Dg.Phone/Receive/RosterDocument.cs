using System.Security.Cryptography;
using System.Text;
using System.Text.Json;
using Dg.Phone.Nostr;

namespace Dg.Phone.Receive;

public sealed record ParsedRoster(RosterIntent Intent, IReadOnlyList<RosterAgent> Agents);

public static class RosterDocument
{
    public const int Version = 1;
    public const string IntentTag = "dg-roster";
    public const string BodyTag = "dg-agents";
    public const int Limit = 16;
    public const int HardCap = 64;
    public const int MaxBodyLength = 8192;

    private static readonly JsonDocumentOptions ParseOptions = new() { MaxDepth = 10_000 };

    public static IReadOnlyList<int> LegacyChatKinds { get; } =
    [NostrKinds.Chat, NostrKinds.FileMessage];

    public static IReadOnlyList<int> LegacyControlKinds { get; } =
    [NostrKinds.FileRequest, NostrKinds.Receipt, NostrKinds.Presence];

    public static string LegacyPeerDisposition(int kind)
    {
        if (kind is NostrKinds.Chat or NostrKinds.FileMessage)
            return "chat";
        return kind is NostrKinds.FileRequest or NostrKinds.Receipt or NostrKinds.Presence
            ? "control"
            : "ignore";
    }

    public static List<RosterAgent> Canonical(IEnumerable<RosterAgent> agents)
    {
        List<RosterAgent> sorted = [.. agents];
        sorted.Sort(
            static (left, right) =>
            {
                var byHandle = string.CompareOrdinal(left.Handle, right.Handle);
                return byHandle != 0 ? byHandle : string.CompareOrdinal(left.Npub, right.Npub);
            }
        );
        return sorted;
    }

    public static string Hash(IEnumerable<RosterAgent> agents)
    {
        StringBuilder text = new();
        foreach (var agent in Canonical(agents))
        {
            if (text.Length > 0)
                text.Append('\n');
            text.Append(agent.Handle)
                .Append('\t')
                .Append(agent.Npub)
                .Append('\t')
                .Append(agent.Runtime ?? "");
        }
        return Convert.ToHexStringLower(SHA256.HashData(Encoding.UTF8.GetBytes(text.ToString())));
    }

    public static string Serialize(IEnumerable<RosterAgent> agents)
    {
        StringBuilder text = new("{\"v\":1,\"agents\":[");
        var first = true;
        foreach (var agent in Canonical(agents))
        {
            if (!first)
                text.Append(',');
            first = false;
            text.Append("{\"handle\":\"")
                .Append(agent.Handle)
                .Append("\",\"npub\":\"")
                .Append(agent.Npub)
                .Append('"');
            if (agent.Runtime is { } runtime)
                text.Append(",\"runtime\":\"").Append(runtime).Append('"');
            text.Append('}');
        }
        return text.Append("]}").ToString();
    }

    public static List<RosterAgent>? Parse(string raw)
    {
        ArgumentNullException.ThrowIfNull(raw);
        if (raw.Length > MaxBodyLength)
            return null;
        JsonDocument document;
        try
        {
            document = JsonDocument.Parse(raw, ParseOptions);
        }
        catch (JsonException)
        {
            return null;
        }
        using (document)
        {
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object)
                return null;
            JsonElement? version = null;
            JsonElement? agents = null;
            foreach (var property in root.EnumerateObject())
            {
                if (NameIs(property, "v"u8))
                    version = property.Value;
                else if (NameIs(property, "agents"u8))
                    agents = property.Value;
            }
            if (
                version is not { ValueKind: JsonValueKind.Number } number
                || !number.TryGetDouble(out var parsedVersion)
                || parsedVersion != Version
            )
                return null;
            if (agents is not { ValueKind: JsonValueKind.Array } list)
                return null;
            if (list.GetArrayLength() > HardCap)
                return null;
            List<RosterAgent> result = [];
            HashSet<string> handles = new(StringComparer.Ordinal);
            HashSet<string> npubs = new(StringComparer.Ordinal);
            foreach (var entry in list.EnumerateArray())
            {
                if (result.Count >= Limit)
                    break;
                if (ParseAgent(entry) is not { } agent)
                    continue;
                if (handles.Contains(agent.Handle) || npubs.Contains(agent.Npub))
                    continue;
                handles.Add(agent.Handle);
                npubs.Add(agent.Npub);
                result.Add(agent);
            }
            return result;
        }
    }

    public static ParsedRoster? FromControl(ControlRumor control)
    {
        ArgumentNullException.ThrowIfNull(control);
        if (control.Kind != NostrKinds.Roster)
            return null;
        if (RosterIntents.FromTag(RumorBody.TagValue(control.Tags, IntentTag)) is not { } intent)
            return null;
        if (RumorBody.TagValue(control.Tags, BodyTag) is not { } body)
            return null;
        return Parse(body) is { } agents ? new ParsedRoster(intent, agents) : null;
    }

    private static RosterAgent? ParseAgent(JsonElement entry)
    {
        if (entry.ValueKind != JsonValueKind.Object)
            return null;
        JsonElement? handle = null;
        JsonElement? npub = null;
        JsonElement? runtime = null;
        foreach (var property in entry.EnumerateObject())
        {
            if (NameIs(property, "handle"u8))
                handle = property.Value;
            else if (NameIs(property, "npub"u8))
                npub = property.Value;
            else if (NameIs(property, "runtime"u8))
                runtime = property.Value;
        }
        if (handle is not { ValueKind: JsonValueKind.String } handleValue)
            return null;
        var handleText = TextOf(handleValue);
        if (handleText is null || !HandleRules.IsHandle(handleText))
            return null;
        if (npub is not { ValueKind: JsonValueKind.String } npubValue)
            return null;
        var npubText = TextOf(npubValue);
        if (npubText is null || NpubCodec.Canonical(npubText) is not { } canonicalNpub)
            return null;
        var runtimeText = runtime is { ValueKind: JsonValueKind.String } runtimeValue
            ? AgentRuntimes.Known(TextOf(runtimeValue))
            : null;
        return new RosterAgent(handleText, canonicalNpub, runtimeText);
    }

    private static bool NameIs(JsonProperty property, ReadOnlySpan<byte> name)
    {
        try
        {
            return property.NameEquals(name);
        }
        catch (InvalidOperationException)
        {
            return false;
        }
    }

    private static string? TextOf(JsonElement element)
    {
        try
        {
            return element.GetString();
        }
        catch (InvalidOperationException)
        {
            return null;
        }
    }
}
