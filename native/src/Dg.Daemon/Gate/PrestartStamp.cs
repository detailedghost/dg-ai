using System.Text.Json;
using Dg.Core.Paths;
using Dg.Daemon.Store;

namespace Dg.Daemon.Gate;

public sealed record PrestartStamp(string Version, int Schema)
{
    public const string FileName = "native-prestart.json";

    public static PrestartStamp Current { get; } = new(DaemonBuild.PackageVersion, DaemonDb.SchemaVersion);

    public static string PathFor(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        return Path.Combine(paths.DaemonDir, FileName);
    }

    public static PrestartStamp? Read(string path)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        try
        {
            if (!File.Exists(path))
                return null;
            var file = JsonSerializer.Deserialize(File.ReadAllBytes(path), GateJsonContext.Default.StampFile);
            return file is { Version: { } version, Schema: { } schema } ? new PrestartStamp(version, schema) : null;
        }
        catch (Exception ex) when (ex is JsonException or IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }
}
