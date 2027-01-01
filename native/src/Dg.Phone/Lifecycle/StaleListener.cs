using System.Text.Json;
using Dg.Core.Paths;
using Dg.Phone.Listener;

namespace Dg.Phone.Lifecycle;

public static class StaleListener
{
    /// <returns>true when a live listener of ours runs another version or another key set, so the native verb must give NotNative.</returns>
    public static bool Check(DgPaths paths, string version, IReadOnlyList<KeyPub> keys, Func<int, HolderVerdict>? verdict = null)
    {
        ArgumentNullException.ThrowIfNull(paths);
        ArgumentException.ThrowIfNullOrEmpty(version);
        ArgumentNullException.ThrowIfNull(keys);
        if (Read(paths) is not { } record || record.Pid == Environment.ProcessId || !LockHolder.ProcessAlive(record.Pid))
            return false;
        if ((verdict ?? LockHolder.Verdict)(record.Pid) == HolderVerdict.Foreign)
            return false;
        return record.Version != version || (record.Keys is not null && record.Keys != PidFile.Fingerprint(keys));
    }

    private readonly record struct Recorded(int Pid, string? Version, string? Keys);

    private static Recorded? Read(DgPaths paths)
    {
        try
        {
            using var document = JsonDocument.Parse(File.ReadAllText(PidFile.PathIn(paths)));
            var root = document.RootElement;
            if (root.ValueKind != JsonValueKind.Object || !root.TryGetProperty("pid", out var pid) || !pid.TryGetInt32(out var number) || number <= 0)
                return null;
            return new Recorded(number, Text(root, "version"), Text(root, "keys"));
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException or JsonException or InvalidOperationException)
        {
            return null;
        }
    }

    private static string? Text(JsonElement root, string name) =>
        root.TryGetProperty(name, out var value) && value.ValueKind == JsonValueKind.String ? value.GetString() : null;
}
