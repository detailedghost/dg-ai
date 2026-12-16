using Dg.Core.Files;
using Dg.Core.Json;
using Dg.Core.Paths;

namespace Dg.Daemon.Gate;

public sealed record ActiveDaemonRecord(int Pid, int Port, string InstanceId, string? Home, string StateDir, string Version);

public sealed record ActiveDaemonFact(ActiveDaemonRecord Record, bool Live, bool SameStateDir);

public static class ActiveDaemonFile
{
    public const string FileName = "active-daemon.json";

    public static string PathFor(DgPathSeams seams)
    {
        ArgumentNullException.ThrowIfNull(seams);
        var env = new Dictionary<string, string?>(seams.Env, ProcessEnvironment.Comparer);
        env.Remove("DG_HOME");
        env.Remove("DG_PATH_FENCE");
        return Path.Combine(DgPaths.Resolve(seams with { Env = env }).GetOrThrow().DaemonDir, FileName);
    }

    public static ActiveDaemonRecord? Read(string path)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        try
        {
            return File.Exists(path) && JsJson.TryParse(PrivateFile.ReadAllBytes(path), out var value) ? Parse(value!) : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    public static byte[] Serialize(ActiveDaemonRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);
        var buffer = new System.Buffers.ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("pid");
        writer.Number(record.Pid);
        writer.PropertyName("port");
        writer.Number(record.Port);
        writer.PropertyName("instanceId");
        writer.String(record.InstanceId);
        writer.PropertyName("version");
        writer.String(record.Version);
        writer.PropertyName("home");
        if (record.Home is null)
            writer.Null();
        else
            writer.String(record.Home);
        writer.PropertyName("stateDir");
        writer.String(record.StateDir);
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }

    public static bool SameStateDir(string a, string b, bool windows)
    {
        ArgumentNullException.ThrowIfNull(a);
        ArgumentNullException.ThrowIfNull(b);
        var left = RealPath.Resolve(a) ?? a;
        var right = RealPath.Resolve(b) ?? b;
        return windows
            ? string.Equals(left, right, StringComparison.OrdinalIgnoreCase)
            : string.Equals(left, right, StringComparison.Ordinal);
    }

    private static ActiveDaemonRecord? Parse(JsValue value)
    {
        if (
            value.Kind != JsKind.Object
            || !Whole(value, "pid", out var pid)
            || !Whole(value, "port", out var port)
            || !Text(value, "instanceId", out var instanceId)
            || !Text(value, "stateDir", out var stateDir)
            || !Text(value, "version", out var version)
            || !value.TryGetProperty("home", out var home)
        )
            return null;
        if (home!.Kind == JsKind.Null)
            return new ActiveDaemonRecord(pid, port, instanceId, null, stateDir, version);
        return home.Kind == JsKind.String
            ? new ActiveDaemonRecord(pid, port, instanceId, home.AsString(), stateDir, version)
            : null;
    }

    private static bool Whole(JsValue owner, string name, out int number)
    {
        number = 0;
        if (!owner.TryGetProperty(name, out var found) || found!.Kind != JsKind.Number)
            return false;
        var raw = found.AsNumber();
        if (raw != Math.Truncate(raw) || raw is < int.MinValue or > int.MaxValue)
            return false;
        number = (int)raw;
        return true;
    }

    private static bool Text(JsValue owner, string name, out string text)
    {
        text = "";
        if (!owner.TryGetProperty(name, out var found) || found!.Kind != JsKind.String)
            return false;
        text = found.AsString();
        return true;
    }
}
