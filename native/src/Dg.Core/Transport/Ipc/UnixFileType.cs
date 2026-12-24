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
    private const uint StatxTypeAndIno = 0x101;
    private const int LinuxInoOffset = 32;
    private const int LinuxDevMajorOffset = 136;
    private const int LinuxDevMinorOffset = 140;
    private const int MacDevOffset = 0;
    private const int MacInoOffset = 8;

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Statx(int dirFd, string path, int flags, uint mask, byte[] buffer);

    [LibraryImport("libc", EntryPoint = "lstat", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Lstat(string path, byte[] buffer);

    [LibraryImport("libc", EntryPoint = "lstat$INODE64", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int LstatInode64(string path, byte[] buffer);

    internal readonly record struct SocketIdentity(ulong Device, ulong Inode);

    public static bool TryIdentity(string path, out SocketIdentity identity)
    {
        identity = default;
        var buffer = new byte[512];
        if (OperatingSystem.IsLinux())
        {
            if (Statx(AtFdCwd, path, AtSymlinkNoFollow, StatxTypeAndIno, buffer) != 0 || !IsSocketMode(buffer, LinuxModeOffset))
                return false;
            var device = ((ulong)BinaryPrimitives.ReadUInt32LittleEndian(buffer.AsSpan(LinuxDevMajorOffset)) << 32)
                | BinaryPrimitives.ReadUInt32LittleEndian(buffer.AsSpan(LinuxDevMinorOffset));
            identity = new SocketIdentity(device, BinaryPrimitives.ReadUInt64LittleEndian(buffer.AsSpan(LinuxInoOffset)));
            return true;
        }
        if (OperatingSystem.IsMacOS())
        {
            if (MacStat(path, buffer) != 0 || !IsSocketMode(buffer, MacModeOffset))
                return false;
            identity = new SocketIdentity(
                BinaryPrimitives.ReadUInt32LittleEndian(buffer.AsSpan(MacDevOffset)),
                BinaryPrimitives.ReadUInt64LittleEndian(buffer.AsSpan(MacInoOffset))
            );
            return true;
        }
        return false;
    }

    private static int MacStat(string path, byte[] buffer) =>
        RuntimeInformation.ProcessArchitecture == Architecture.X64 ? LstatInode64(path, buffer) : Lstat(path, buffer);

    private static bool IsSocketMode(byte[] buffer, int offset) =>
        (BinaryPrimitives.ReadUInt16LittleEndian(buffer.AsSpan(offset)) & TypeMask) == SocketType;

    public static bool IsSocket(string path)
    {
        var buffer = new byte[512];
        if (OperatingSystem.IsLinux())
            return Statx(AtFdCwd, path, AtSymlinkNoFollow, StatxType, buffer) == 0
                && (BinaryPrimitives.ReadUInt16LittleEndian(buffer.AsSpan(LinuxModeOffset)) & TypeMask) == SocketType;
        if (OperatingSystem.IsMacOS())
            return MacStat(path, buffer) == 0 && IsSocketMode(buffer, MacModeOffset);
        return false;
    }
}
