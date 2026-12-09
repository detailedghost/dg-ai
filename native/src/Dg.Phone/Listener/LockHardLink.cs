using System.Runtime.InteropServices;

namespace Dg.Phone.Listener;

public enum LinkResult
{
    Created,
    Exists,
    Failed,
}

internal static partial class LockHardLink
{
    private const int PosixExists = 17;
    private const int WindowsFileExists = 80;
    private const int WindowsAlreadyExists = 183;

    public static LinkResult Create(string existing, string link)
    {
        if (OperatingSystem.IsWindows())
        {
            if (CreateHardLinkW(link, existing, 0) != 0)
                return LinkResult.Created;
            return Marshal.GetLastPInvokeError() is WindowsFileExists or WindowsAlreadyExists
                ? LinkResult.Exists
                : LinkResult.Failed;
        }
        if (Link(existing, link) == 0)
            return LinkResult.Created;
        return Marshal.GetLastPInvokeError() == PosixExists ? LinkResult.Exists : LinkResult.Failed;
    }

    [LibraryImport(
        "libc",
        EntryPoint = "link",
        SetLastError = true,
        StringMarshalling = StringMarshalling.Utf8
    )]
    private static partial int Link(string existing, string link);

    [LibraryImport(
        "kernel32.dll",
        EntryPoint = "CreateHardLinkW",
        SetLastError = true,
        StringMarshalling = StringMarshalling.Utf16
    )]
    private static partial int CreateHardLinkW(string link, string existing, nint attributes);
}
