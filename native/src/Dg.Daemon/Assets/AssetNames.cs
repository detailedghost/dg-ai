using System.Text;
using Dg.Core.Json;
using Dg.Daemon.Http;

namespace Dg.Daemon.Assets;

public readonly record struct AssetContentType(string ContentType, bool Inline);

public static class AssetNames
{
    private const string Fallback = "application/octet-stream";

    /// <summary>The assertFlatSegment rule of assets/safe-path.ts.</summary>
    public static bool IsFlatSegment(string name) =>
        name.Length > 0
        && name is not ("." or "..")
        && name.IndexOfAny(['/', '\\', '\0']) < 0
        && !(OperatingSystem.IsWindows() && Path.IsPathRooted(name));

    /// <summary>Uppercase or lowercase 8-4-4-4-12 hex, the session folder pattern of the start sweep.</summary>
    public static bool IsUuidShaped(string name)
    {
        if (name.Length != 36)
            return false;
        for (var i = 0; i < name.Length; i++)
        {
            var dash = i is 8 or 13 or 18 or 23;
            if (dash ? name[i] != '-' : !char.IsAsciiHexDigit(name[i]))
                return false;
        }
        return true;
    }

    public static AssetContentType ContentTypeOf(string filename) =>
        Extension(filename).ToLowerInvariant() switch
        {
            ".png" => new("image/png", true),
            ".jpg" or ".jpeg" => new("image/jpeg", true),
            ".gif" => new("image/gif", true),
            ".webp" => new("image/webp", true),
            ".svg" => new("image/svg+xml", false),
            ".html" or ".htm" => new("text/html", false),
            _ => new(Fallback, false),
        };

    public static string Disposition(AssetContentType type, string filename)
    {
        if (type.Inline)
            return "inline";
        var ascii = new StringBuilder(filename.Length);
        foreach (var c in filename)
            ascii.Append(c is < '\x20' or > '\x7e' or '"' or '\\' ? '_' : c);
        var trimmed = JsWhiteSpace.Trim(ascii.ToString());
        var fallback = trimmed.Length > 0 ? trimmed : "asset";
        return $"attachment; filename=\"{fallback}\"; filename*=UTF-8''{JsUri.EncodeExtendedValue(filename)}";
    }

    private static string Extension(string name)
    {
        var dot = name.LastIndexOf('.');
        return dot <= 0 || name == ".." ? "" : name[dot..];
    }
}
