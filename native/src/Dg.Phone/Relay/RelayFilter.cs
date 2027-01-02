using System.Buffers;
using System.Text.Json;
using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public sealed record RelayFilter
{
    public IReadOnlyList<string>? Ids { get; init; }

    public IReadOnlyList<int>? Kinds { get; init; }

    public IReadOnlyList<string>? Authors { get; init; }

    public IReadOnlyList<string>? PTags { get; init; }

    public long? Since { get; init; }

    public long? Until { get; init; }

    public int? Limit { get; init; }

    public bool Matches(NostrEvent value)
    {
        ArgumentNullException.ThrowIfNull(value);
        if (Ids is not null && (value.Id is null || !Holds(Ids, value.Id)))
            return false;
        if (Kinds is not null && !Holds(Kinds, value.Kind))
            return false;
        if (Authors is not null && !Holds(Authors, value.Pubkey))
            return false;
        if (PTags is not null && !AddressesAny(value.Tags))
            return false;
        if (Until is { } until && value.CreatedAt > until)
            return false;
        return Since is not { } since || since == 0 || value.CreatedAt >= since;
    }

    public byte[] ToJson()
    {
        var buffer = new ArrayBufferWriter<byte>(128);
        using (var writer = new Utf8JsonWriter(buffer))
            Write(writer);
        return buffer.WrittenSpan.ToArray();
    }

    internal void Write(Utf8JsonWriter writer)
    {
        writer.WriteStartObject();
        if (Ids is not null)
            WriteStrings(writer, "ids"u8, Ids);
        if (Kinds is not null)
        {
            writer.WriteStartArray("kinds"u8);
            foreach (var kind in Kinds)
                writer.WriteNumberValue(kind);
            writer.WriteEndArray();
        }
        if (Authors is not null)
            WriteStrings(writer, "authors"u8, Authors);
        if (PTags is not null)
            WriteStrings(writer, "#p"u8, PTags);
        if (Since is { } since)
            writer.WriteNumber("since"u8, since);
        if (Until is { } until)
            writer.WriteNumber("until"u8, until);
        if (Limit is { } limit)
            writer.WriteNumber("limit"u8, limit);
        writer.WriteEndObject();
    }

    private static void WriteStrings(
        Utf8JsonWriter writer,
        ReadOnlySpan<byte> name,
        IReadOnlyList<string> values
    )
    {
        writer.WriteStartArray(name);
        foreach (var value in values)
            writer.WriteStringValue(value);
        writer.WriteEndArray();
    }

    private bool AddressesAny(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        for (var i = 0; i < tags.Count; i++)
        {
            var tag = tags[i];
            if (tag.Count > 1 && tag[0] == "p" && Holds(PTags!, tag[1]))
                return true;
        }
        return false;
    }

    private static bool Holds(IReadOnlyList<string> values, string wanted)
    {
        for (var i = 0; i < values.Count; i++)
        {
            if (string.Equals(values[i], wanted, StringComparison.Ordinal))
                return true;
        }
        return false;
    }

    private static bool Holds(IReadOnlyList<int> values, int wanted)
    {
        for (var i = 0; i < values.Count; i++)
        {
            if (values[i] == wanted)
                return true;
        }
        return false;
    }
}
