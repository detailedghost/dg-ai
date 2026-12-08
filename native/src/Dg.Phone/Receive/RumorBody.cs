using System.Globalization;
using Dg.Phone.Nostr;

namespace Dg.Phone.Receive;

public readonly record struct RumorBody(
    string Text,
    ImageOffer? Offer,
    bool Phi,
    string? Ext,
    string? FromExt
)
{
    private const long MaxSafeInteger = 9007199254740991;

    public static RumorBody Of(int kind, string content, IReadOnlyList<IReadOnlyList<string>> tags)
    {
        ArgumentNullException.ThrowIfNull(content);
        ArgumentNullException.ThrowIfNull(tags);
        var ext = ExtensionTag(tags, NostrTags.Ext);
        var fromExt = ExtensionTag(tags, NostrTags.FromExt);
        var phi = HasPhiMark(tags);
        if (kind != NostrKinds.FileMessage)
            return new RumorBody(content, null, phi, ext, fromExt);
        return ParseOffer(content, tags) is { } offer
            ? new RumorBody(ImageText.Image, offer, phi, ext, fromExt)
            : new RumorBody(ImageText.Unavailable("bad offer"), null, phi, ext, fromExt);
    }

    internal static string? TagValue(IReadOnlyList<IReadOnlyList<string>> tags, string name)
    {
        foreach (var tag in tags)
        {
            if (tag.Count > 0 && tag[0] == name)
                return tag.Count > 1 ? tag[1] : null;
        }
        return null;
    }

    internal static ImageOffer? ParseOffer(
        string content,
        IReadOnlyList<IReadOnlyList<string>> tags
    )
    {
        var x = TagValue(tags, "x");
        var ox = TagValue(tags, "ox");
        var key = TagValue(tags, "decryption-key");
        var nonce = TagValue(tags, "decryption-nonce");
        var size = TagValue(tags, "size");
        if (TagValue(tags, "encryption-algorithm") != "aes-gcm")
            return null;
        if (!HandleRules.IsHex64(x) || !HandleRules.IsHex64(ox) || !HandleRules.IsHex64(key))
            return null;
        if (!IsNonce(nonce) || !IsSize(size))
            return null;
        if (!string.Equals(content, $"{ImageText.WormholeScheme}{x}", StringComparison.Ordinal))
            return null;
        var bytes = long.Parse(size!, CultureInfo.InvariantCulture);
        return bytes > MaxSafeInteger ? null : new ImageOffer(x!, ox!, bytes, key!, nonce!);
    }

    private static bool HasPhiMark(IReadOnlyList<IReadOnlyList<string>> tags)
    {
        foreach (var tag in tags)
        {
            if (tag.Count > 1 && tag[0] == NostrTags.Phi && tag[1] == "1")
                return true;
        }
        return false;
    }

    private static string? ExtensionTag(IReadOnlyList<IReadOnlyList<string>> tags, string name) =>
        TagValue(tags, name) is { } value && HandleRules.IsHandle(value) ? value : null;

    private static bool IsNonce(string? value)
    {
        if (value is null || value.Length is not (24 or 32))
            return false;
        foreach (var c in value)
        {
            if (!(c is >= '0' and <= '9' or >= 'a' and <= 'f'))
                return false;
        }
        return true;
    }

    private static bool IsSize(string? value)
    {
        if (value is null || value.Length is 0 or > 16 || value[0] is < '1' or > '9')
            return false;
        foreach (var c in value)
        {
            if (c is < '0' or > '9')
                return false;
        }
        return true;
    }
}
