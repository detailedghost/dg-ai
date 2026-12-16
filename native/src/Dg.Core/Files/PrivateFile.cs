using System.Runtime.InteropServices;
using Dg.Core.Process;

namespace Dg.Core.Files;

public static partial class PrivateFile
{
    private const int AlreadyExists = 183;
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

    private const int ReplaceAttempts = 30;

    public static void WriteAtomic(string path, ReadOnlySpan<byte> data)
    {
        var temp = $"{path}.{Environment.ProcessId}.{Guid.NewGuid()}.tmp";
        try
        {
            Create(temp, data);
            Replace(temp, path);
        }
        catch
        {
            File.Delete(temp);
            throw;
        }
    }

    private static void Replace(string temp, string path)
    {
        for (var attempt = 1; ; attempt++)
        {
            try
            {
                File.Move(temp, path, overwrite: true);
                return;
            }
            catch (UnauthorizedAccessException) when (OperatingSystem.IsWindows() && attempt < ReplaceAttempts)
            {
                Thread.Sleep(Math.Min(attempt * 10, 100));
            }
        }
    }

    public static byte[] ReadAllBytes(string path)
    {
        using var stream = OpenShared(path);
        var bytes = new byte[stream.Length];
        stream.ReadExactly(bytes);
        return bytes;
    }

    public static string ReadAllText(string path)
    {
        using var reader = new StreamReader(OpenShared(path));
        return reader.ReadToEnd();
    }

    private static FileStream OpenShared(string path) =>
        new(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);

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

    /// <summary>Creates one owner-only directory; throws <see cref="DirectoryExistsException"/> when the path exists.</summary>
    public static void CreateNewDirectory(string path)
    {
        ArgumentException.ThrowIfNullOrEmpty(path);
        if (OperatingSystem.IsWindows())
        {
            if (CreateDirectoryW(path, 0))
                return;
            var code = Marshal.GetLastPInvokeError();
            throw code == AlreadyExists ? new DirectoryExistsException(path) : new IOException($"cannot create {path} (error {code})");
        }
        if (Posix.mkdir(path, (uint)OwnerAll) == 0)
            return;
        var errno = Marshal.GetLastPInvokeError();
        throw errno == Posix.FileExists ? new DirectoryExistsException(path) : new IOException($"cannot create {path} (errno {errno})");
    }

    [LibraryImport("kernel32.dll", SetLastError = true, StringMarshalling = StringMarshalling.Utf16)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool CreateDirectoryW(string path, nint securityAttributes);
}
