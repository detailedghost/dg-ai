using System.Buffers;
using System.Globalization;
using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Daemon.Errors;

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

    public static JsValue ReadStrict(string path)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        if (!File.Exists(path))
            return JsJson.Parse(EmptyObject);
        if (!JsJson.TryParse(File.ReadAllBytes(path), out var parsed))
            throw new DaemonCliException($"{path}: not valid JSON (the text is not valid JSON)");
        return parsed!.Kind == JsKind.Object
            ? parsed
            : throw new DaemonCliException($"{path}: top level must be an object");
    }

    public static void Write(string path, IReadOnlyDictionary<string, JsValue?> patch)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        ArgumentNullException.ThrowIfNull(patch);
        var directory = Path.GetDirectoryName(Path.GetFullPath(path))!;
        PrivateFile.EnsureDirectory(directory);
        InstallLock.With(
            directory,
            () =>
            {
                PrivateFile.WriteAtomic(path, Merge(ReadTolerant(path), patch));
                return 0;
            }
        );
    }

    private static byte[] Merge(JsValue current, IReadOnlyDictionary<string, JsValue?> patch)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer, 2);
        writer.BeginObject();
        foreach (var (name, value) in current.Properties)
        {
            if (!patch.TryGetValue(name, out var replacement))
            {
                writer.PropertyName(name);
                writer.Value(value);
            }
            else if (replacement is not null)
            {
                writer.PropertyName(name);
                writer.Value(replacement);
            }
        }
        foreach (var (name, value) in patch)
        {
            if (value is not null && !current.TryGetProperty(name, out _))
            {
                writer.PropertyName(name);
                writer.Value(value);
            }
        }
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }
}
