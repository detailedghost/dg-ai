using System.Runtime.InteropServices;

namespace Dg.Daemon.Credentials;

internal static partial class PosixAccess
{
    private const int WriteOk = 2;
    private const int ExecuteOk = 1;

    public static bool IsExecutable(string path)
    {
        try
        {
            return Access(path, ExecuteOk) == 0;
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
        {
            return false;
        }
    }

    public static bool IsWritable(string path)
    {
        try
        {
            return Access(path, WriteOk) == 0;
        }
        catch (Exception e) when (e is DllNotFoundException or EntryPointNotFoundException)
        {
            return false;
        }
    }

    [LibraryImport("libc", EntryPoint = "access", StringMarshalling = StringMarshalling.Utf8)]
    private static partial int Access(string path, int mode);
}
