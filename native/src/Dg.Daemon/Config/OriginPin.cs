using System.Buffers;
using Dg.Core.Json;
using Dg.Daemon.Http;

namespace Dg.Daemon.Config;

public static class OriginPin
{
    private const string Key = "pinnedOrigin";

    public static bool Check(string configPath, string origin) =>
        !ConfigStore.ReadTolerant(configPath).TryGetProperty(Key, out var pinned)
        || pinned is { Kind: JsKind.String } && pinned.AsString() == origin;

    public static void PinIfUnset(string configPath, string origin)
    {
        if (!ConfigStore.ReadTolerant(configPath).TryGetProperty(Key, out _))
            Pin(configPath, origin);
    }

    public static string? Get(string configPath)
    {
        if (!ConfigStore.ReadTolerant(configPath).TryGetProperty(Key, out var value) || value is not { Kind: JsKind.String })
            return null;
        var pinned = value.AsString();
        if (!pinned.StartsWith("chrome-extension:", StringComparison.Ordinal) || pinned == Origin.ChromeExtensionOrigin)
            return pinned;
        Pin(configPath, Origin.ChromeExtensionOrigin);
        return Origin.ChromeExtensionOrigin;
    }

    public static void Clear(string configPath) =>
        ConfigStore.Write(configPath, new Dictionary<string, JsValue?> { [Key] = null });

    private static void Pin(string configPath, string origin)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.String(origin);
        ConfigStore.Write(configPath, new Dictionary<string, JsValue?> { [Key] = JsJson.Parse(buffer.WrittenSpan) });
    }
}
