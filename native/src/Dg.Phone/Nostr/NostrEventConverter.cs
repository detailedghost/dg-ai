using System.Text.Json;
using System.Text.Json.Serialization;

namespace Dg.Phone.Nostr;

internal sealed class NostrEventConverter : JsonConverter<NostrEvent>
{
    private const double MaxSafeInteger = 9007199254740992;

    public override NostrEvent Read(
        ref Utf8JsonReader reader,
        Type typeToConvert,
        JsonSerializerOptions options
    )
    {
        if (reader.TokenType != JsonTokenType.StartObject)
            throw new JsonException();
        string? id = null;
        string? pubkey = null;
        string? content = null;
        string? sig = null;
        long? createdAt = null;
        long? kind = null;
        string[][]? tags = null;
        while (reader.Read() && reader.TokenType == JsonTokenType.PropertyName)
        {
            if (reader.ValueTextEquals("id"u8))
                id = ReadOptionalString(ref reader);
            else if (reader.ValueTextEquals("sig"u8))
                sig = ReadOptionalString(ref reader);
            else if (reader.ValueTextEquals("pubkey"u8))
                pubkey = ReadString(ref reader);
            else if (reader.ValueTextEquals("content"u8))
                content = ReadString(ref reader);
            else if (reader.ValueTextEquals("created_at"u8))
                createdAt = ReadInteger(ref reader);
            else if (reader.ValueTextEquals("kind"u8))
                kind = ReadInteger(ref reader);
            else if (reader.ValueTextEquals("tags"u8))
                tags = ReadTags(ref reader);
            else
            {
                reader.Read();
                reader.Skip();
            }
        }
        if (
            pubkey is null
            || content is null
            || tags is null
            || createdAt is not { } createdAtValue
            || kind is not { } kindValue
            || kindValue is < int.MinValue or > int.MaxValue
        )
            throw new JsonException();
        return new NostrEvent
        {
            Id = id,
            Pubkey = pubkey,
            CreatedAt = createdAtValue,
            Kind = (int)kindValue,
            Tags = tags,
            Content = content,
            Sig = sig,
        };
    }

    public override void Write(
        Utf8JsonWriter writer,
        NostrEvent value,
        JsonSerializerOptions options
    ) => writer.WriteRawValue(NostrJson.Serialize(value), skipInputValidation: true);

    private static string ReadString(ref Utf8JsonReader reader)
    {
        reader.Read();
        return reader.TokenType == JsonTokenType.String
            ? reader.GetString()!
            : throw new JsonException();
    }

    private static string? ReadOptionalString(ref Utf8JsonReader reader)
    {
        reader.Read();
        if (reader.TokenType == JsonTokenType.String)
            return reader.GetString();
        reader.Skip();
        return null;
    }

    private static long ReadInteger(ref Utf8JsonReader reader)
    {
        reader.Read();
        if (reader.TokenType != JsonTokenType.Number)
            throw new JsonException();
        if (reader.TryGetInt64(out var whole))
            return whole;
        if (
            !reader.TryGetDouble(out var number)
            || Math.Abs(number) > MaxSafeInteger
            || Math.Floor(number) != number
        )
            throw new JsonException();
        return (long)number;
    }

    private static string[][] ReadTags(ref Utf8JsonReader reader)
    {
        reader.Read();
        if (reader.TokenType != JsonTokenType.StartArray)
            throw new JsonException();
        var tags = new List<string[]>();
        while (reader.Read() && reader.TokenType != JsonTokenType.EndArray)
        {
            if (reader.TokenType != JsonTokenType.StartArray)
                throw new JsonException();
            var tag = new List<string>();
            while (reader.Read() && reader.TokenType != JsonTokenType.EndArray)
            {
                if (reader.TokenType != JsonTokenType.String)
                    throw new JsonException();
                tag.Add(reader.GetString()!);
            }
            tags.Add([.. tag]);
        }
        return [.. tags];
    }
}
