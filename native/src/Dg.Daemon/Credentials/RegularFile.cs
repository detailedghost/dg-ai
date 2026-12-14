using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Dg.Daemon.Credentials;

/// <summary>Reads a file only when it is a regular file, through a non-blocking open, so a FIFO never blocks the caller.</summary>
internal static partial class RegularFile
{
    private const int LinuxAtFdCwd = -100;
    private const uint LinuxStatxType = 0x1;
    private const int LinuxStatxModeOffset = 28;
    private const int MacModeOffset = 4;
    private const int StatBufferSize = 512;
    private const int LinuxNonBlock = 0x800;
    private const int LinuxCloExec = 0x80000;
    private const int MacNonBlock = 0x4;
    private const int MacCloExec = 0x1000000;
    private const ushort ModeTypeMask = 0xF000;
    private const ushort ModeRegular = 0x8000;

    public static bool Is(string path)
    {
        if (OperatingSystem.IsWindows())
            return File.Exists(path);
        try
        {
            return IsRegularOnUnix(path);
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
        {
            return false;
        }
    }

    public static bool TryReadAll(string path, out byte[] bytes)
    {
        bytes = [];
        if (!Is(path))
            return false;
        try
        {
            using var stream = OpenRead(path);
            if (stream is null || !stream.CanSeek)
                return false;
            using var buffer = new MemoryStream();
            stream.CopyTo(buffer);
            bytes = buffer.ToArray();
            return true;
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            return false;
        }
    }

    private static FileStream? OpenRead(string path)
    {
        if (OperatingSystem.IsWindows())
            return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete);
        var handle = Open(path, OperatingSystem.IsMacOS() ? MacNonBlock | MacCloExec : LinuxNonBlock | LinuxCloExec);
        if (handle.IsInvalid)
        {
            handle.Dispose();
            return null;
        }
        return new FileStream(handle, FileAccess.Read, 1);
    }

    private static bool IsRegularOnUnix(string path)
    {
        Span<byte> buffer = stackalloc byte[StatBufferSize];
        ref var bufferRef = ref MemoryMarshal.GetReference(buffer);
        if (OperatingSystem.IsLinux())
        {
            if (Statx(LinuxAtFdCwd, path, 0, LinuxStatxType, ref bufferRef) != 0)
                return false;
            return (BinaryPrimitives.ReadUInt32LittleEndian(buffer) & LinuxStatxType) != 0
                && IsRegularMode(BinaryPrimitives.ReadUInt16LittleEndian(buffer[LinuxStatxModeOffset..]));
        }
        var status = RuntimeInformation.ProcessArchitecture == Architecture.X64 ? MacStatX64(path, ref bufferRef) : MacStat(path, ref bufferRef);
        return status == 0 && IsRegularMode(BinaryPrimitives.ReadUInt16LittleEndian(buffer[MacModeOffset..]));
    }

    private static bool IsRegularMode(ushort mode) => (mode & ModeTypeMask) == ModeRegular;

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Statx(int dirFd, string path, int flags, uint mask, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "open", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial SafeFileHandle Open(string path, int flags);

    [LibraryImport("libc", EntryPoint = "stat", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int MacStat(string path, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "stat$INODE64", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int MacStatX64(string path, ref byte buffer);
}
