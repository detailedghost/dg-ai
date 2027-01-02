using System.Buffers;
using Dg.Core.Files;
using Dg.Core.Json;

namespace Dg.Daemon.Serve;

/// <summary>Port of markRunning and markStopping of crash-notice.ts.</summary>
public static class RunMark
{
    public const string FileName = "running.json";
    public const string CrashFileName = "crashed.json";

    private const string BootIdPath = "/proc/sys/kernel/random/boot_id";

    public static IReadOnlyList<string> NoticeArgv { get; } = ["daemon", "__crash-notice"];

    public static IReadOnlyList<string> GaveUpArgv { get; } = [.. NoticeArgv, "gave-up"];

    /// <summary>Records that this daemon runs. True when the last daemon left its own mark, so nobody asked it to stop.</summary>
    public static bool Write(string daemonDir, int pid)
    {
        ArgumentException.ThrowIfNullOrEmpty(daemonDir);
        var mark = Path.Combine(daemonDir, FileName);
        var left = File.Exists(mark);
        PrivateFile.EnsureDirectory(daemonDir);
        if (left)
            File.Move(mark, Path.Combine(daemonDir, CrashFileName), overwrite: true);
        PrivateFile.WriteAtomic(mark, Serialize(pid));
        return left;
    }

    /// <summary>Records that a person, a signal or the idle limit asked the daemon <paramref name="pid"/> to stop.</summary>
    public static void Forget(string daemonDir, int pid)
    {
        ArgumentException.ThrowIfNullOrEmpty(daemonDir);
        var mark = Path.Combine(daemonDir, FileName);
        try
        {
            if (File.Exists(mark) && Names(PrivateFile.ReadAllBytes(mark), pid))
                File.Delete(mark);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }

    private static bool Names(byte[] json, int pid) =>
        JsJson.TryParse(json, out var value)
        && value!.TryGetProperty("pid", out var held)
        && held is { Kind: JsKind.Number }
        && held.AsNumber() == pid;

    private static byte[] Serialize(int pid)
    {
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("pid");
        writer.Number(pid);
        writer.PropertyName("bootId");
        writer.String(BootId());
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }

    private static string BootId()
    {
        try
        {
            return File.Exists(BootIdPath) ? File.ReadAllText(BootIdPath).Trim() : "";
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return "";
        }
    }
}
