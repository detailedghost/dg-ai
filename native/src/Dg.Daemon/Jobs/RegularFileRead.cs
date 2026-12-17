using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Dg.Daemon.Jobs;

internal enum FileReadOutcome
{
    Read,
    Missing,
    NotRegular,
    TooLarge,
}

/// <summary>Opens read-only and non-blocking, then checks the type and size on the open handle, so a FIFO never blocks the read.</summary>
internal static partial class RegularFileRead
{
    private const int NoSuchEntry = 2;
    private const int NotDirectory = 20;
    private const int LinuxEmptyPath = 0x1000;
    private const uint LinuxStatxTypeAndSize = 0x1 | 0x200;
    private const int LinuxStatxModeOffset = 28;
    private const int LinuxStatxSizeOffset = 40;
    private const int MacModeOffset = 4;
    private const int MacSizeOffset = 96;
    private const int StatBufferSize = 512;
    private const int LinuxNonBlock = 0x800;
    private const int LinuxCloExec = 0x80000;
    private const int MacNonBlock = 0x4;
    private const int MacCloExec = 0x1000000;
    private const ushort ModeTypeMask = 0xF000;
    private const ushort ModeRegular = 0x8000;

    public static FileReadOutcome TryRead(string path, long maxBytes, out byte[] bytes) => TryRead(path, maxBytes, out bytes, out _);

    /// <param name="mode">The st_mode of the open handle; 0 on Windows.</param>
    /// <param name="notDirectoryIsMissing">When false, a path below a regular file throws instead of reading as missing.</param>
    public static FileReadOutcome TryRead(string path, long maxBytes, out byte[] bytes, out int mode, bool notDirectoryIsMissing = true)
    {
        bytes = [];
        mode = 0;
        if (OperatingSystem.IsWindows())
            return TryReadWindows(path, maxBytes, out bytes);
        var handle = Open(path, OperatingSystem.IsMacOS() ? MacNonBlock | MacCloExec : LinuxNonBlock | LinuxCloExec);
        if (handle.IsInvalid)
        {
            var errno = Marshal.GetLastPInvokeError();
            handle.Dispose();
            return errno == NoSuchEntry || (errno == NotDirectory && notDirectoryIsMissing)
                ? FileReadOutcome.Missing
                : throw new IOException($"cannot open {path}: errno {errno}");
        }
        using (handle)
        {
            var (stMode, size) = Fstat(handle);
            mode = stMode;
            if ((stMode & ModeTypeMask) != ModeRegular)
                return FileReadOutcome.NotRegular;
            if (size > maxBytes)
                return FileReadOutcome.TooLarge;
            using var stream = new FileStream(handle, FileAccess.Read, 1);
            using var buffer = new MemoryStream();
            stream.CopyTo(buffer);
            bytes = buffer.ToArray();
            return FileReadOutcome.Read;
        }
    }

    private static FileReadOutcome TryReadWindows(string path, long maxBytes, out byte[] bytes)
    {
        bytes = [];
        FileStream stream;
        try
        {
            if ((File.GetAttributes(path) & (FileAttributes.Directory | FileAttributes.Device)) != 0)
                return FileReadOutcome.NotRegular;
            stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        }
        catch (Exception error) when (error is FileNotFoundException or DirectoryNotFoundException)
        {
            return FileReadOutcome.Missing;
        }
        using (stream)
        {
            if (stream.Length > maxBytes)
                return FileReadOutcome.TooLarge;
            using var buffer = new MemoryStream();
            stream.CopyTo(buffer);
            bytes = buffer.ToArray();
            return FileReadOutcome.Read;
        }
    }

    private static (ushort Mode, long Size) Fstat(SafeFileHandle handle)
    {
        Span<byte> buffer = stackalloc byte[StatBufferSize];
        ref var bufferRef = ref MemoryMarshal.GetReference(buffer);
        var fd = (int)handle.DangerousGetHandle();
        int status;
        if (OperatingSystem.IsLinux())
        {
            status = Statx(fd, "", LinuxEmptyPath, LinuxStatxTypeAndSize, ref bufferRef);
            if (status == 0)
                return (BinaryPrimitives.ReadUInt16LittleEndian(buffer[LinuxStatxModeOffset..]), (long)BinaryPrimitives.ReadUInt64LittleEndian(buffer[LinuxStatxSizeOffset..]));
        }
        else
        {
            status = RuntimeInformation.ProcessArchitecture == Architecture.X64 ? MacFstatX64(fd, ref bufferRef) : MacFstat(fd, ref bufferRef);
            if (status == 0)
                return (BinaryPrimitives.ReadUInt16LittleEndian(buffer[MacModeOffset..]), BinaryPrimitives.ReadInt64LittleEndian(buffer[MacSizeOffset..]));
        }
        throw new IOException($"fstat failed with errno {Marshal.GetLastPInvokeError()}");
    }

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int Statx(int dirFd, string path, int flags, uint mask, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "fstat", SetLastError = true)]
    private static partial int MacFstat(int fd, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "fstat$INODE64", SetLastError = true)]
    private static partial int MacFstatX64(int fd, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "open", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial SafeFileHandle Open(string path, int flags);
}
