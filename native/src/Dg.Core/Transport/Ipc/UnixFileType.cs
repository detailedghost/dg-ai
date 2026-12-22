using System.Buffers.Binary;
using System.Runtime.InteropServices;

namespace Dg.Core.Transport.Ipc;

internal static partial class UnixFileType
{
    private const int AtFdCwd = -100;
    private const int AtSymlinkNoFollow = 0x100;
    private const uint StatxType = 1;
    private const int LinuxModeOffset = 28;
    private const int MacModeOffset = 4;
    private const ushort TypeMask = 0xF000;
    private const ushort SocketType = 0xC000;

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Statx(int dirFd, string path, int flags, uint mask, byte[] buffer);

    [LibraryImport("libc", EntryPoint = "lstat", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Lstat(string path, byte[] buffer);

    public static bool IsSocket(string path)
    {
        var buffer = new byte[512];
        if (OperatingSystem.IsLinux())
            return Statx(AtFdCwd, path, AtSymlinkNoFollow, StatxType, buffer) == 0
                && (BinaryPrimitives.ReadUInt16LittleEndian(buffer.AsSpan(LinuxModeOffset)) & TypeMask) == SocketType;
        if (OperatingSystem.IsMacOS())
            return Lstat(path, buffer) == 0
                && (BinaryPrimitives.ReadUInt16LittleEndian(buffer.AsSpan(MacModeOffset)) & TypeMask) == SocketType;
        return false;
    }
}
