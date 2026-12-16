using System.Buffers.Binary;
using System.Runtime.InteropServices;
using Dg.Core.Files;
using Microsoft.Win32.SafeHandles;

namespace Dg.Daemon.Assets;

internal sealed class AssetPathUnsafeException(string message) : Exception(message);

internal sealed class AssetMissingException(string message) : Exception(message);

internal enum EntryKind
{
    Missing,
    Regular,
    Directory,
    Symlink,
    Other,
}

/// <summary>The staged-file rules of assets/safe-path.ts, register.ts, delete.ts and cleanup.ts.</summary>
internal static partial class AssetFiles
{
    public const string Leaf = "dg-assets";

    private const int LinuxAtFdCwd = -100;
    private const int LinuxSymlinkNoFollow = 0x100;
    private const int LinuxEmptyPath = 0x1000;
    private const uint LinuxStatxType = 0x1;
    private const int LinuxStatxModeOffset = 28;
    private const int MacModeOffset = 4;
    private const int StatBufferSize = 512;
    private const int NoSuchEntry = 2;
    private const ushort ModeTypeMask = 0xF000;
    private const ushort ModeRegular = 0x8000;
    private const ushort ModeDirectory = 0x4000;
    private const ushort ModeSymlink = 0xA000;
    private const int LinuxNoFollow = 0x20000;
    private const int LinuxArmNoFollow = 0x8000;
    private const int LinuxNonBlock = 0x800;
    private const int LinuxCloExec = 0x80000;
    private const int MacNoFollow = 0x100;
    private const int MacNonBlock = 0x4;
    private const int MacCloExec = 0x1000000;

    public static string Root(string setting) => Path.Join(setting, Leaf);

    public static EntryKind Lstat(string path)
    {
        if (OperatingSystem.IsWindows())
        {
            var info = new FileInfo(path);
            if (!info.Exists && !Directory.Exists(path))
                return EntryKind.Missing;
            if (info.LinkTarget is not null)
                return EntryKind.Symlink;
            return (info.Attributes & FileAttributes.Directory) != 0 ? EntryKind.Directory : EntryKind.Regular;
        }
        Span<byte> buffer = stackalloc byte[StatBufferSize];
        ref var bufferRef = ref MemoryMarshal.GetReference(buffer);
        int status;
        ushort mode;
        if (OperatingSystem.IsLinux())
        {
            status = Statx(LinuxAtFdCwd, path, LinuxSymlinkNoFollow, LinuxStatxType, ref bufferRef);
            mode = BinaryPrimitives.ReadUInt16LittleEndian(buffer[LinuxStatxModeOffset..]);
        }
        else
        {
            status = RuntimeInformation.ProcessArchitecture == Architecture.X64 ? MacLstatX64(path, ref bufferRef) : MacLstat(path, ref bufferRef);
            mode = BinaryPrimitives.ReadUInt16LittleEndian(buffer[MacModeOffset..]);
        }
        if (status != 0)
        {
            var errno = Marshal.GetLastPInvokeError();
            return errno == NoSuchEntry ? EntryKind.Missing : throw new IOException($"lstat {path} failed with errno {errno}");
        }
        return (mode & ModeTypeMask) switch
        {
            ModeRegular => EntryKind.Regular,
            ModeDirectory => EntryKind.Directory,
            ModeSymlink => EntryKind.Symlink,
            _ => EntryKind.Other,
        };
    }

    public static void AssertFlat(string name)
    {
        if (!AssetNames.IsFlatSegment(name))
            throw new AssetPathUnsafeException($"\"{name}\" is not a flat path segment");
    }

    public static void EnsureRealDirectory(string path, string message)
    {
        PrivateFile.EnsureDirectory(path);
        if (Lstat(path) != EntryKind.Directory)
            throw new AssetPathUnsafeException(message);
    }

    public static void Stage(string root, string sessionId, string assetId, ReadOnlySpan<byte> file)
    {
        EnsureRealDirectory(root, $"asset root {root} is not a real directory");
        var sessionDir = Path.Join(root, sessionId);
        EnsureRealDirectory(sessionDir, $"asset session directory {sessionDir} is not a real directory");
        var options = new FileStreamOptions
        {
            Mode = FileMode.CreateNew,
            Access = FileAccess.Write,
            Share = FileShare.None,
            BufferSize = 0,
        };
        if (!OperatingSystem.IsWindows())
            options.UnixCreateMode = UnixFileMode.UserRead | UnixFileMode.UserWrite;
        using var stream = new FileStream(Path.Join(sessionDir, assetId), options);
        RandomAccess.Write(stream.SafeFileHandle, file, 0);
    }

    public static string Resolve(string root, string sessionId, string storedName)
    {
        if (!Path.IsPathRooted(root))
            throw new AssetPathUnsafeException($"assets root {root} is not absolute");
        AssertFlat(sessionId);
        AssertFlat(storedName);
        switch (Lstat(root))
        {
            case EntryKind.Missing:
                throw new AssetMissingException($"assets root {root} does not exist");
            case EntryKind.Symlink:
                throw new AssetPathUnsafeException($"assets root {root} is a symbolic link");
            case not EntryKind.Directory:
                throw new AssetPathUnsafeException($"assets root {root} is not a directory");
        }
        var sessionDir = Path.Join(root, sessionId);
        Component(sessionDir, storedName, EntryKind.Directory);
        var target = Path.Join(sessionDir, storedName);
        Component(target, storedName, EntryKind.Regular);
        return target;
    }

    private static void Component(string path, string storedName, EntryKind expected)
    {
        var kind = Lstat(path);
        if (kind == EntryKind.Missing)
            throw new AssetMissingException($"asset \"{storedName}\" was never staged");
        if (kind == EntryKind.Symlink)
            throw new AssetPathUnsafeException($"{path} is a symbolic link");
        if (kind != expected)
            throw new AssetPathUnsafeException($"{path} is not a {(expected == EntryKind.Regular ? "regular file" : "directory")}");
    }

    /// <summary>Opens with O_NOFOLLOW and O_NONBLOCK, so neither a link nor a FIFO swapped in after the checks is read.</summary>
    public static FileStream OpenRead(string path, string storedName)
    {
        if (OperatingSystem.IsWindows())
        {
            try
            {
                return new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite | FileShare.Delete, 1);
            }
            catch (FileNotFoundException)
            {
                throw new AssetMissingException($"asset \"{storedName}\" was never staged");
            }
        }
        var handle = Open(path, ReadFlags());
        if (handle.IsInvalid)
        {
            var errno = Marshal.GetLastPInvokeError();
            handle.Dispose();
            throw errno == NoSuchEntry
                ? new AssetMissingException($"asset \"{storedName}\" was never staged")
                : new AssetPathUnsafeException($"asset \"{storedName}\" could not be opened without following a link: errno {errno}");
        }
        try
        {
            if ((Fstat(handle) & ModeTypeMask) != ModeRegular)
                throw new AssetPathUnsafeException($"asset \"{storedName}\" is not a regular file");
            return new FileStream(handle, FileAccess.Read, 1);
        }
        catch
        {
            handle.Dispose();
            throw;
        }
    }

    private static ushort Fstat(SafeFileHandle handle)
    {
        Span<byte> buffer = stackalloc byte[StatBufferSize];
        ref var bufferRef = ref MemoryMarshal.GetReference(buffer);
        var fd = (int)handle.DangerousGetHandle();
        int status;
        ushort mode;
        if (OperatingSystem.IsLinux())
        {
            status = Statx(fd, "", LinuxEmptyPath | LinuxSymlinkNoFollow, LinuxStatxType, ref bufferRef);
            mode = BinaryPrimitives.ReadUInt16LittleEndian(buffer[LinuxStatxModeOffset..]);
        }
        else
        {
            status = RuntimeInformation.ProcessArchitecture == Architecture.X64 ? MacFstatX64(fd, ref bufferRef) : MacFstat(fd, ref bufferRef);
            mode = BinaryPrimitives.ReadUInt16LittleEndian(buffer[MacModeOffset..]);
        }
        return status == 0 ? mode : throw new IOException($"fstat failed with errno {Marshal.GetLastPInvokeError()}");
    }

    public static void RemoveFileIfRegular(string path)
    {
        if (Lstat(path) == EntryKind.Regular)
            File.Delete(path);
    }

    public static string? RootIfOwned(string root) => Lstat(root) == EntryKind.Directory ? root : null;

    public static void RemoveSessionDirectory(string root, string sessionId)
    {
        AssertFlat(sessionId);
        var target = Path.Join(root, sessionId);
        if (Lstat(target) == EntryKind.Directory)
            Directory.Delete(target, recursive: true);
    }

    private static int ReadFlags()
    {
        if (OperatingSystem.IsMacOS())
            return MacNoFollow | MacNonBlock | MacCloExec;
        var noFollow = RuntimeInformation.ProcessArchitecture is Architecture.Arm64 or Architecture.Arm ? LinuxArmNoFollow : LinuxNoFollow;
        return noFollow | LinuxNonBlock | LinuxCloExec;
    }

    [LibraryImport("libc", EntryPoint = "statx", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int Statx(int dirFd, string path, int flags, uint mask, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "lstat", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int MacLstat(string path, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "lstat$INODE64", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial int MacLstatX64(string path, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "fstat", SetLastError = true)]
    private static partial int MacFstat(int fd, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "fstat$INODE64", SetLastError = true)]
    private static partial int MacFstatX64(int fd, ref byte buffer);

    [LibraryImport("libc", EntryPoint = "open", StringMarshalling = StringMarshalling.Utf8, SetLastError = true)]
    private static partial SafeFileHandle Open(string path, int flags);
}
