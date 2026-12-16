using System.Buffers;
using Dg.Core.Files;
using Dg.Core.Json;

namespace Dg.Core.Daemon;

public static class PidFile
{
    public static byte[] Serialize(DaemonHandle handle)
    {
        ArgumentNullException.ThrowIfNull(handle);
        var buffer = new ArrayBufferWriter<byte>();
        var writer = new JsJsonWriter(buffer);
        writer.BeginObject();
        writer.PropertyName("pid");
        writer.Number(handle.Pid);
        writer.PropertyName("port");
        writer.Number(handle.Port);
        writer.PropertyName("instanceId");
        writer.String(handle.InstanceId);
        writer.PropertyName("versions");
        writer.BeginObject();
        writer.PropertyName("package");
        writer.String(handle.Versions.Package);
        writer.PropertyName("protocol");
        writer.Number(handle.Versions.Protocol);
        writer.EndObject();
        writer.EndObject();
        return buffer.WrittenSpan.ToArray();
    }

    public static DaemonHandle? Read(string pidPath)
    {
        ArgumentException.ThrowIfNullOrEmpty(pidPath);
        try
        {
            return File.Exists(pidPath) && JsJson.TryParse(PrivateFile.ReadAllBytes(pidPath), out var value)
                ? DaemonHandle.Validate(value!)
                : null;
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return null;
        }
    }

    public static void Write(string pidPath, DaemonHandle handle)
    {
        ArgumentException.ThrowIfNullOrEmpty(pidPath);
        PrivateFile.EnsureDirectory(Path.GetDirectoryName(pidPath)!);
        PrivateFile.WriteAtomic(pidPath, Serialize(handle));
    }

    public static void RemoveOwnedBy(string pidPath, double pid, string instanceId, Action<string>? afterRename = null)
    {
        ArgumentException.ThrowIfNullOrEmpty(pidPath);
        bool Owns(DaemonHandle? handle) => handle is not null && handle.Pid == pid && handle.InstanceId == instanceId;

        if (!Owns(Read(pidPath)))
            return;
        var claimed = $"{pidPath}.{Environment.ProcessId}.{Guid.NewGuid()}.reap";
        try
        {
            File.Move(pidPath, claimed);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
        {
            return;
        }
        try
        {
            afterRename?.Invoke(claimed);
            if (Owns(Read(claimed)))
                return;
            try
            {
                HardLink.TryCreate(claimed, pidPath);
            }
            catch (Exception ex) when (ex is IOException or UnauthorizedAccessException)
            {
                File.Move(claimed, pidPath, overwrite: true);
            }
        }
        finally
        {
            File.Delete(claimed);
        }
    }
}
