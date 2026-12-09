using System.Security.Cryptography;
using System.Text;

namespace Dg.Phone.Crypto;

public static class EventId
{
    public static string Compute(
        string pubkey,
        long createdAt,
        int kind,
        IReadOnlyList<IReadOnlyList<string>> tags,
        string content
    )
    {
        var json = Serialize(pubkey, createdAt, kind, tags, content);
        Span<byte> hash = stackalloc byte[32];
        SHA256.HashData(Encoding.UTF8.GetBytes(json), hash);
        return Convert.ToHexStringLower(hash);
    }

    public static string Serialize(
        string pubkey,
        long createdAt,
        int kind,
        IReadOnlyList<IReadOnlyList<string>> tags,
        string content
    )
    {
        ArgumentNullException.ThrowIfNull(pubkey);
        ArgumentNullException.ThrowIfNull(tags);
        ArgumentNullException.ThrowIfNull(content);
        var builder = new StringBuilder(content.Length + 128);
        builder.Append("[0,");
        AppendString(builder, pubkey);
        builder.Append(',').Append(createdAt).Append(',').Append(kind).Append(',');
        AppendTags(builder, tags);
        builder.Append(',');
        AppendString(builder, content);
        return builder.Append(']').ToString();
    }

    internal static void AppendTags(
        StringBuilder builder,
        IReadOnlyList<IReadOnlyList<string>> tags
    )
    {
        builder.Append('[');
        for (var i = 0; i < tags.Count; i++)
        {
            if (i > 0)
                builder.Append(',');
            builder.Append('[');
            var tag = tags[i];
            for (var j = 0; j < tag.Count; j++)
            {
                if (j > 0)
                    builder.Append(',');
                AppendString(builder, tag[j]);
            }
            builder.Append(']');
        }
        builder.Append(']');
    }

    internal static void AppendString(StringBuilder builder, string value)
    {
        builder.Append('"');
        for (var i = 0; i < value.Length; i++)
        {
            var c = value[i];
            switch (c)
            {
                case '"':
                    builder.Append("\\\"");
                    break;
                case '\\':
                    builder.Append("\\\\");
                    break;
                case '\b':
                    builder.Append("\\b");
                    break;
                case '\f':
                    builder.Append("\\f");
                    break;
                case '\n':
                    builder.Append("\\n");
                    break;
                case '\r':
                    builder.Append("\\r");
                    break;
                case '\t':
                    builder.Append("\\t");
                    break;
                case < ' ':
                    AppendEscape(builder, c);
                    break;
                case >= '\ud800'
                and <= '\udbff'
                    when i + 1 < value.Length && value[i + 1] is >= '\udc00' and <= '\udfff':
                    builder.Append(c).Append(value[++i]);
                    break;
                case >= '\ud800' and <= '\udfff':
                    AppendEscape(builder, c);
                    break;
                default:
                    builder.Append(c);
                    break;
            }
        }
        builder.Append('"');
    }

    private static void AppendEscape(StringBuilder builder, char c) =>
        builder
            .Append("\\u")
            .Append(((int)c).ToString("x4", System.Globalization.CultureInfo.InvariantCulture));
}
