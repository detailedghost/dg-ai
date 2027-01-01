using System.Collections.Immutable;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Xml;

namespace Dg.Daemon.Track;

public sealed record SyndicationDocument(string? Title, ImmutableArray<SyndicationEntry> Entries);

public sealed record SyndicationEntry(
    string? Id,
    string? Link,
    string? Title,
    string? Published,
    string? Summary
)
{
    public static SyndicationEntry Create(
        string? id,
        string? link,
        string? title,
        string? published,
        string? summary
    )
    {
        id = EmptyToNull(id);
        link = EmptyToNull(link);
        if (link is null && id is not null && LooksLikeUrl(id))
            link = id;
        return new SyndicationEntry(
            id,
            link,
            EmptyToNull(title),
            EmptyToNull(published),
            EmptyToNull(summary)
        );
    }

    private static bool LooksLikeUrl(string value) =>
        value.StartsWith("https://", StringComparison.OrdinalIgnoreCase)
        || value.StartsWith("http://", StringComparison.OrdinalIgnoreCase);

    private static string? EmptyToNull(string? value) => string.IsNullOrEmpty(value) ? null : value;
}

public readonly record struct SyndicationResult(SyndicationDocument? Document, string? Error)
{
    public bool IsOk => Error is null;

    public static SyndicationResult Ok(SyndicationDocument document) => new(document, null);

    public static SyndicationResult Fail(string error) => new(null, error);
}

/// <summary>Reads RSS 2.0 and Atom. A DTD is refused, so the body cannot pull in an external entity.</summary>
public static class SyndicationParse
{
    private static readonly XmlReaderSettings Settings = new()
    {
        DtdProcessing = DtdProcessing.Prohibit,
        IgnoreComments = true,
        IgnoreProcessingInstructions = true,
        CloseInput = true,
    };

    public static SyndicationResult Parse(ReadOnlyMemory<byte> xml)
    {
        if (xml.IsEmpty)
            return SyndicationResult.Fail("empty document");
        try
        {
            using var stream = StreamOf(xml);
            using var reader = XmlReader.Create(stream, Settings);
            return Read(reader);
        }
        catch (XmlException ex)
        {
            return SyndicationResult.Fail(ex.Message);
        }
    }

    private static MemoryStream StreamOf(ReadOnlyMemory<byte> xml)
    {
        if (
            MemoryMarshal.TryGetArray(xml, out var segment)
            && segment.Array is not null
        )
            return new MemoryStream(
                segment.Array,
                segment.Offset,
                segment.Count,
                writable: false
            );
        return new MemoryStream(xml.ToArray(), writable: false);
    }

    private static SyndicationResult Read(XmlReader reader)
    {
        string? root = null;
        string? feedTitle = null;
        var entries = ImmutableArray.CreateBuilder<SyndicationEntry>();
        var inEntry = false;
        var entryDepth = 0;
        var inChannel = false;
        string? id = null;
        string? link = null;
        var linkIsAlternate = false;
        string? title = null;
        string? published = null;
        string? updated = null;
        string? summary = null;
        while (reader.Read())
        {
            if (reader.NodeType == XmlNodeType.EndElement && inEntry && reader.Depth == entryDepth)
            {
                entries.Add(
                    SyndicationEntry.Create(id, link, title, published ?? updated, summary)
                );
                inEntry = false;
                id = link = title = published = updated = summary = null;
                linkIsAlternate = false;
                continue;
            }
            if (
                reader.NodeType == XmlNodeType.EndElement
                && inChannel
                && reader.LocalName == "channel"
            )
            {
                inChannel = false;
                continue;
            }
            if (reader.NodeType != XmlNodeType.Element)
                continue;
            root ??= reader.LocalName;
            if (!inEntry && reader.LocalName == "channel" && reader.Depth == 1)
            {
                inChannel = true;
                continue;
            }
            if (!inEntry && reader.LocalName is "item" or "entry")
            {
                if (reader.IsEmptyElement)
                {
                    entries.Add(SyndicationEntry.Create(null, null, null, null, null));
                    continue;
                }
                inEntry = true;
                entryDepth = reader.Depth;
                continue;
            }
            if (inEntry && reader.Depth == entryDepth + 1)
            {
                switch (reader.LocalName)
                {
                    case "guid":
                    case "id":
                        id ??= Text(reader);
                        break;
                    case "title":
                        title ??= Text(reader);
                        break;
                    case "link":
                        ConsiderLink(reader, ref link, ref linkIsAlternate);
                        break;
                    case "pubDate":
                    case "published":
                        published = Text(reader);
                        break;
                    case "updated":
                        updated ??= Text(reader);
                        break;
                    case "description":
                    case "summary":
                    case "content":
                        summary ??= Text(reader);
                        break;
                    default:
                        SkipElement(reader);
                        break;
                }
                continue;
            }
            if (
                !inEntry
                && reader.LocalName == "title"
                && feedTitle is null
                && IsFeedTitle(root, inChannel, reader.Depth)
            )
                feedTitle = Text(reader);
        }
        if (inEntry)
            entries.Add(SyndicationEntry.Create(id, link, title, published ?? updated, summary));
        if (root is not ("rss" or "feed"))
            return SyndicationResult.Fail("not an RSS 2.0 or Atom feed");
        return SyndicationResult.Ok(new SyndicationDocument(feedTitle, entries.ToImmutable()));
    }

    private static bool IsFeedTitle(string? root, bool inChannel, int depth) =>
        root == "feed" ? depth == 1 : inChannel && depth == 2;

    private static void SkipElement(XmlReader reader)
    {
        if (reader.IsEmptyElement)
            return;
        var depth = reader.Depth;
        while (reader.Read())
        {
            if (reader.Depth <= depth)
                break;
        }
    }

    private static void ConsiderLink(XmlReader reader, ref string? link, ref bool alternate)
    {
        var href = reader.GetAttribute("href");
        var rel = reader.GetAttribute("rel");
        var text = Text(reader);
        var candidate = string.IsNullOrWhiteSpace(href) ? text : href.Trim();
        if (candidate.Length == 0)
            return;
        var isAlternate =
            rel is null || rel.Equals("alternate", StringComparison.OrdinalIgnoreCase);
        if (link is null || (isAlternate && !alternate))
        {
            link = candidate;
            alternate = isAlternate;
        }
    }

    private static string Text(XmlReader reader)
    {
        if (reader.IsEmptyElement)
            return "";
        var depth = reader.Depth;
        var text = new StringBuilder();
        while (reader.Read())
        {
            if (reader.Depth <= depth)
                break;
            if (reader.NodeType is XmlNodeType.Text or XmlNodeType.CDATA)
                text.Append(reader.Value);
        }
        return Collapse(text.ToString());
    }

    public static string Collapse(string? value)
    {
        if (string.IsNullOrWhiteSpace(value))
            return "";
        var builder = new StringBuilder(value.Length);
        var pending = false;
        foreach (var character in value.Trim())
        {
            if (char.IsWhiteSpace(character))
            {
                pending = builder.Length > 0;
                continue;
            }
            if (pending)
            {
                builder.Append(' ');
                pending = false;
            }
            builder.Append(character);
        }
        return builder.ToString();
    }

    public static string Truncate(string value, int max)
    {
        if (value.Length <= max)
            return value;
        if (max > 0 && char.IsHighSurrogate(value[max - 1]))
            max--;
        return max <= 0 ? "" : value[..max];
    }
}

public static class FeedIdentity
{
    public static string Of(SyndicationEntry entry, Uri feed)
    {
        ArgumentNullException.ThrowIfNull(entry);
        ArgumentNullException.ThrowIfNull(feed);
        if (!string.IsNullOrEmpty(entry.Id))
            return Bound(entry.Id);
        var link = Absolute(entry.Link, feed);
        if (!string.IsNullOrEmpty(link))
            return Bound(link);
        var material =
            (entry.Title ?? "") + "\n" + (entry.Published ?? "") + "\n" + (entry.Summary ?? "");
        return "sha256:" + Hex(Encoding.UTF8.GetBytes(material));
    }

    public static string? Absolute(string? raw, Uri feed)
    {
        if (string.IsNullOrWhiteSpace(raw))
            return null;
        if (!Uri.TryCreate(raw.Trim(), UriKind.RelativeOrAbsolute, out var uri))
            return null;
        if (!uri.IsAbsoluteUri && !Uri.TryCreate(feed, uri, out uri))
            return null;
        if (!uri.IsAbsoluteUri)
            return null;
        if (uri.Scheme != Uri.UriSchemeHttps && uri.Scheme != Uri.UriSchemeHttp)
            return null;
        return uri.AbsoluteUri;
    }

    private static string Bound(string value) =>
        value.Length <= 512 ? value : "sha256:" + Hex(Encoding.UTF8.GetBytes(value));

    private static string Hex(byte[] data) =>
        Convert.ToHexString(SHA256.HashData(data)).ToLowerInvariant();
}
