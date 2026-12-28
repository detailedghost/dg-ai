namespace Dg.Spikes.Tray;

public sealed class TrayLock : IDisposable
{
    private readonly FileStream stream;

    private TrayLock(FileStream stream) => this.stream = stream;

    public static TrayLock? TryTake(string path)
    {
        Directory.CreateDirectory(Path.GetDirectoryName(path)!);
        try
        {
            var stream = new FileStream(path, FileMode.OpenOrCreate, FileAccess.ReadWrite, FileShare.None);
            stream.SetLength(0);
            var line = System.Text.Encoding.UTF8.GetBytes($"{{\"pid\":{Environment.ProcessId},\"version\":\"spike\"}}\n");
            stream.Write(line);
            stream.Flush();
            return new TrayLock(stream);
        }
        catch (IOException)
        {
            return null;
        }
    }

    public static string? ReadHolder(string path)
    {
        try
        {
            using var shared = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
            using var reader = new StreamReader(shared);
            return reader.ReadToEnd().Trim();
        }
        catch (IOException)
        {
            return null;
        }
    }

    public void Dispose() => stream.Dispose();
}
