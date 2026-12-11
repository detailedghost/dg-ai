namespace Dg.Core.Files;

public static class PrivateFile
{
    private const UnixFileMode OwnerReadWrite = UnixFileMode.UserRead | UnixFileMode.UserWrite;
    private const UnixFileMode OwnerAll = OwnerReadWrite | UnixFileMode.UserExecute;

    public static void Create(string path, ReadOnlySpan<byte> data)
    {
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.Write,
            Share = FileShare.None,
        };
        if (!OperatingSystem.IsWindows())
            options.UnixCreateMode = OwnerReadWrite;
        using var stream = new FileStream(path, options);
        stream.Write(data);
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(path, OwnerReadWrite);
    }

    public static void WriteAtomic(string path, ReadOnlySpan<byte> data)
    {
        var temp = $"{path}.{Environment.ProcessId}.{Guid.NewGuid()}.tmp";
        try
        {
            Create(temp, data);
            File.Move(temp, path, overwrite: true);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }

    public static void EnsureDirectory(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            Directory.CreateDirectory(path);
            return;
        }
        Directory.CreateDirectory(path, OwnerAll);
        File.SetUnixFileMode(path, OwnerAll);
    }
}
