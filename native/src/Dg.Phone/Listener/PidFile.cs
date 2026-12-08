using System.Security.Cryptography;
using System.Text;
using Dg.Core.Paths;
using Dg.Phone.Crypto;

namespace Dg.Phone.Listener;

public static class PidFile
{
    private const int FingerprintChars = 16;

    public static string PathIn(DgPaths paths) => Path.Join(paths.PhoneRoot, "listener.pid");

    public static string Fingerprint(IReadOnlyList<KeyPub> keys)
    {
        var lines = new string[keys.Count];
        for (var i = 0; i < keys.Count; i++)
            lines[i] = $"{keys[i].Id}:{keys[i].Pub}";
        Array.Sort(lines, StringComparer.Ordinal);
        var digest = SHA256.HashData(Encoding.UTF8.GetBytes(string.Join('\n', lines)));
        return Convert.ToHexStringLower(digest)[..FingerprintChars];
    }

    public static PidRecord Build(
        int pid,
        long since,
        IReadOnlyList<string>? hookArgv,
        long hookTimeoutMs,
        IReadOnlyList<string> relays,
        IReadOnlyList<KeyPub> keys,
        string version
    )
    {
        ArgumentNullException.ThrowIfNull(relays);
        ArgumentNullException.ThrowIfNull(keys);
        ArgumentException.ThrowIfNullOrEmpty(version);
        var sorted = new KeyPub[keys.Count];
        for (var i = 0; i < keys.Count; i++)
            sorted[i] = new KeyPub(keys[i].Id, keys[i].Pub);
        Array.Sort(sorted, static (a, b) => string.CompareOrdinal(a.Id, b.Id));
        return new PidRecord(
            pid,
            since,
            hookArgv is null ? null : new PidHook(hookArgv, RoundSeconds(hookTimeoutMs)),
            relays,
            Fingerprint(keys),
            sorted,
            version
        );
    }

    public static string Render(PidRecord record)
    {
        ArgumentNullException.ThrowIfNull(record);
        var builder = new StringBuilder(256)
            .Append("{\"pid\":")
            .Append(record.Pid)
            .Append(",\"since\":")
            .Append(record.Since)
            .Append(",\"hook\":");
        if (record.Hook is null)
            builder.Append("null");
        else
        {
            builder.Append("{\"argv\":");
            AppendStrings(builder, record.Hook.Argv);
            builder.Append(",\"timeoutS\":").Append(record.Hook.TimeoutS).Append('}');
        }
        builder.Append(",\"relays\":");
        AppendStrings(builder, record.Relays);
        builder.Append(",\"keys\":");
        EventId.AppendString(builder, record.Keys);
        builder.Append(",\"keyPubs\":[");
        for (var i = 0; i < record.KeyPubs.Count; i++)
        {
            if (i > 0)
                builder.Append(',');
            builder.Append("{\"id\":");
            EventId.AppendString(builder, record.KeyPubs[i].Id);
            builder.Append(",\"pub\":");
            EventId.AppendString(builder, record.KeyPubs[i].Pub);
            builder.Append('}');
        }
        builder.Append("],\"version\":");
        EventId.AppendString(builder, record.Version);
        return builder.Append('}').ToString();
    }

    public static void Write(DgPaths paths, PidRecord record)
    {
        ArgumentNullException.ThrowIfNull(paths);
        Files.PrivateFile.EnsureDir(paths.PhoneRoot);
        var path = PathIn(paths);
        var temp = $"{path}.{Environment.ProcessId}.{Guid.NewGuid()}.tmp";
        try
        {
            File.WriteAllText(temp, Render(record), new UTF8Encoding(false));
            File.Move(temp, path, overwrite: true);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }

    public static int? LivePid(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        try
        {
            using var document = System.Text.Json.JsonDocument.Parse(File.ReadAllText(PathIn(paths)));
            return document.RootElement.ValueKind == System.Text.Json.JsonValueKind.Object
                && document.RootElement.TryGetProperty("pid", out var value)
                && value.ValueKind == System.Text.Json.JsonValueKind.Number
                && value.TryGetInt32(out var pid)
                && pid > 0
                && LockHolder.ProcessAlive(pid)
                ? pid
                : null;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or System.Text.Json.JsonException)
        {
            return null;
        }
    }

    public static void Remove(DgPaths paths)
    {
        ArgumentNullException.ThrowIfNull(paths);
        try
        {
            File.Delete(PathIn(paths));
        }
        catch (DirectoryNotFoundException) { }
    }

    private static long RoundSeconds(long milliseconds) =>
        (long)Math.Floor(milliseconds / 1000.0 + 0.5);

    private static void AppendStrings(StringBuilder builder, IReadOnlyList<string> values)
    {
        builder.Append('[');
        for (var i = 0; i < values.Count; i++)
        {
            if (i > 0)
                builder.Append(',');
            EventId.AppendString(builder, values[i]);
        }
        builder.Append(']');
    }
}
