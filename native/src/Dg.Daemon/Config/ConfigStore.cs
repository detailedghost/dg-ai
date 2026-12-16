using System.Buffers;
using System.Globalization;
using Dg.Core.Daemon;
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
            if (File.Exists(path) && JsJson.TryParse(PrivateFile.ReadAllBytes(path), out var parsed) && parsed!.Kind == JsKind.Object)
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
        if (!JsJson.TryParse(PrivateFile.ReadAllBytes(path), out var parsed))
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

    /// <summary>Sets or, given null, deletes one jobs entry; the caller holds the InstallLock of the config folder.</summary>
    public static void WriteJobEntry(string path, string name, JsValue? entry)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        ArgumentNullException.ThrowIfNull(name);
        var config = ReadStrict(path);
        config.TryGetProperty("jobs", out var current);
        if (current is not null && !JsRecords.IsRecord(current))
            throw new DaemonCliException($"{path}: \"jobs\" must be an object");
        var jobs = new List<KeyValuePair<string, JsValue>>();
        foreach (var job in current?.Properties ?? [])
        {
            if (job.Key != name)
                jobs.Add(job);
        }
        if (entry is not null)
            jobs.Add(new(name, entry));
        var next = new List<KeyValuePair<string, JsValue>>(config.Properties) { new("jobs", JsRecords.Object(jobs)) };
        PrivateFile.EnsureDirectory(Path.GetDirectoryName(Path.GetFullPath(path))!);
        PreservingFile.Write(path, JsJson.Stringify(JsRecords.Object(next), 2));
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
