using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace Dg.Phone.Store;

internal static partial class RegularFiles
{
    private const int LinuxAtFdCwd = -100;
    private const int LinuxAtSymlinkNofollow = 0x100;
    private const uint LinuxStatxType = 0x1;
    private const int LinuxStatxModeOffset = 28;
    private const int MacModeOffset = 4;
    private const int BufferSize = 512;
    private const ushort ModeTypeMask = 0xF000;
    private const ushort ModeRegular = 0x8000;

    public static bool Is(FileInfo file)
    {
        if (file.LinkTarget is not null)
            return false;
        if (OperatingSystem.IsWindows())
            return true;
        try
        {
            return IsRegularOnUnix(file.FullName);
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
        {
            return false;
        }
    }

    private static bool IsRegularOnUnix(string path)
    {
        Span<byte> buffer = stackalloc byte[BufferSize];
        ref var bufferRef = ref MemoryMarshal.GetReference(buffer);
        if (OperatingSystem.IsLinux())
        {
            if (
                Statx(LinuxAtFdCwd, path, LinuxAtSymlinkNofollow, LinuxStatxType, ref bufferRef)
                != 0
            )
                return false;
            return (BinaryPrimitives.ReadUInt32LittleEndian(buffer) & LinuxStatxType) != 0
                && IsRegularMode(
                    BinaryPrimitives.ReadUInt16LittleEndian(buffer[LinuxStatxModeOffset..])
                );
        }
        var status =
            RuntimeInformation.ProcessArchitecture == Architecture.X64
                ? MacLstatX64(path, ref bufferRef)
                : MacLstat(path, ref bufferRef);
        return status == 0
            && IsRegularMode(BinaryPrimitives.ReadUInt16LittleEndian(buffer[MacModeOffset..]));
    }

    private static bool IsRegularMode(ushort mode) => (mode & ModeTypeMask) == ModeRegular;

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Statx(int dirFd, string path, int flags, uint mask, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "lstat", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int MacLstat(string path, ref byte buffer);

    [LibraryImport(
        "libc",
        EntryPoint = "lstat$INODE64",
        StringMarshalling = StringMarshalling.Utf8
    )]
    private static partial int MacLstatX64(string path, ref byte buffer);
}
