using System.Diagnostics.CodeAnalysis;
using System.Globalization;
using System.Text;
using System.Text.Json;
using Dg.Phone.Crypto;

namespace Dg.Phone.Nostr;

public static class NostrJson
{
    public static string Serialize(NostrEvent value) => Write(value, rumor: false);

    public static string SerializeRumor(NostrEvent value) => Write(value, rumor: true);

    public static bool TryParse(string json, [NotNullWhen(true)] out NostrEvent? value)
    {
        ArgumentNullException.ThrowIfNull(json);
        try
        {
            value = JsonSerializer.Deserialize(json, NostrJsonContext.Default.NostrEvent);
            return value is not null;
        }
        catch (Exception e) when (e is JsonException or InvalidOperationException)
        {
            value = null;
            return false;
        }
    }

    private static string Write(NostrEvent value, bool rumor)
    {
        ArgumentNullException.ThrowIfNull(value);
        var builder = new StringBuilder(value.Content.Length + 256);
        builder.Append('{');
        if (rumor)
        {
            AppendCreatedAt(builder, value);
            AppendContent(builder.Append(','), value);
            AppendTags(builder.Append(','), value);
            AppendKind(builder.Append(','), value);
        }
        else
        {
            AppendKind(builder, value);
            AppendContent(builder.Append(','), value);
            AppendCreatedAt(builder.Append(','), value);
            AppendTags(builder.Append(','), value);
        }
        builder.Append(",\"pubkey\":");
        EventId.AppendString(builder, value.Pubkey);
        if (value.Id is not null)
        {
            builder.Append(",\"id\":");
            EventId.AppendString(builder, value.Id);
        }
        if (!rumor && value.Sig is not null)
        {
            builder.Append(",\"sig\":");
            EventId.AppendString(builder, value.Sig);
        }
        return builder.Append('}').ToString();
    }

    private static void AppendKind(StringBuilder builder, NostrEvent value) =>
        builder.Append("\"kind\":").Append(value.Kind.ToString(CultureInfo.InvariantCulture));

    private static void AppendCreatedAt(StringBuilder builder, NostrEvent value) =>
        builder
            .Append("\"created_at\":")
            .Append(value.CreatedAt.ToString(CultureInfo.InvariantCulture));

    private static void AppendContent(StringBuilder builder, NostrEvent value)
    {
        builder.Append("\"content\":");
        EventId.AppendString(builder, value.Content);
    }

    private static void AppendTags(StringBuilder builder, NostrEvent value)
    {
        builder.Append("\"tags\":");
        EventId.AppendTags(builder, value.Tags);
    }
}
