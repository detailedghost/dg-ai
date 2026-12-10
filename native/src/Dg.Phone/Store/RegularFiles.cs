using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;

namespace Dg.Phone.Store;

internal static partial class RegularFiles
{
    private const int LinuxAtFdCwd = -100;
    private const int LinuxAtSymlinkNofollow = 0x100;
    private const uint LinuxStatxType = 0x1;
    private const int LinuxStatxModeOffset = 28;
    private const int MacModeOffset = 4;
    private const int BufferSize = 512;
    private const int LinuxNonBlock = 0x800;
    private const int LinuxCloExec = 0x80000;
    private const int LinuxNoFollowX86 = 0x20000;
    private const int LinuxNoFollowGeneric = 0x8000;
    private const int MacNonBlock = 0x4;
    private const int MacNoFollow = 0x100;
    private const int MacCloExec = 0x1000000;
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

    public static SafeFileHandle? OpenRead(string path, out int error)
    {
        error = 0;
        var flags = OpenFlags(
            OperatingSystem.IsMacOS(),
            OperatingSystem.IsLinux(),
            RuntimeInformation.ProcessArchitecture
        );
        if (flags is not { } value)
        {
            var info = new FileInfo(path);
            return Is(info)
                ? File.OpenHandle(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete)
                : null;
        }
        var handle = Open(path, value);
        if (handle.IsInvalid)
        {
            error = Marshal.GetLastPInvokeError();
            handle.Dispose();
            return null;
        }
        return handle;
    }

    internal static int? OpenFlags(bool macOs, bool linux, Architecture architecture)
    {
        if (macOs)
            return MacNonBlock | MacNoFollow | MacCloExec;
        if (!linux)
            return null;
        var noFollow =
            architecture is Architecture.X64 or Architecture.X86
                ? LinuxNoFollowX86
                : LinuxNoFollowGeneric;
        return LinuxNonBlock | LinuxCloExec | noFollow;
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

    [LibraryImport("libc", EntryPoint = "open", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial SafeFileHandle Open(string path, int flags);

    [LibraryImport("libc", EntryPoint = "lstat", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int MacLstat(string path, ref byte buffer);

    [LibraryImport(
        "libc",
        EntryPoint = "lstat$INODE64",
        StringMarshalling = StringMarshalling.Utf8
    )]
    private static partial int MacLstatX64(string path, ref byte buffer);
}
