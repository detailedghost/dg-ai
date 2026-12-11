using Dg.Core.Json;

namespace Dg.Daemon.Config;

public static class ConfigStore
{
    private static readonly byte[] EmptyObject = "{}"u8.ToArray();

    public static JsValue ReadTolerant(string path)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        try
        {
            if (File.Exists(path) && JsJson.TryParse(File.ReadAllBytes(path), out var parsed) && parsed!.Kind == JsKind.Object)
                return parsed;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
        }
        return JsJson.Parse(EmptyObject);
    }
}
