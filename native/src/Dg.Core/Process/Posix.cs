using System.Runtime.InteropServices;

namespace Dg.Core.Process;

internal static partial class Posix
{
    public const int SigKill = 9;
    public const int SigPipe = 13;
    public const int SigTerm = 15;
    public const int NotPermitted = 1;
    public const int NoSuchProcess = 3;
    public const int FileExists = 17;

    public const short PollIn = 1;

    [StructLayout(LayoutKind.Sequential)]
    public struct PollFd
    {
        public int Fd;
        public short Events;
        public short Revents;
    }

    [LibraryImport("libc", SetLastError = true)]
    public static partial int poll(ref PollFd fds, nuint count, int timeoutMs);

    [LibraryImport("libc", SetLastError = true)]
    public static partial int kill(int pid, int signal);

    [LibraryImport("libc", SetLastError = true, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int link(string existing, string created);

    [LibraryImport("libc", SetLastError = true, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int mkdir(string path, uint mode);

    [LibraryImport("libc", SetLastError = true)]
    public static partial int setsid();

    [LibraryImport("libc")]
    public static partial uint getuid();

    [LibraryImport("libc", SetLastError = true, StringMarshalling = StringMarshalling.Utf8)]
    public static partial int unsetenv(string name);

    [LibraryImport("libc", SetLastError = true)]
    public static partial int dup2(int source, int target);

    [LibraryImport("libc", SetLastError = true)]
    public static partial nint signal(int signal, nint handler);

    [LibraryImport("libc", SetLastError = true)]
    private static partial int execv(nint path, nint argv);

    public static int Exec(string[] argv)
    {
        var strings = new nint[argv.Length];
        var table = Marshal.AllocHGlobal((argv.Length + 1) * nint.Size);
        try
        {
            for (var i = 0; i < argv.Length; i++)
            {
                strings[i] = Marshal.StringToCoTaskMemUTF8(argv[i]);
                Marshal.WriteIntPtr(table, i * nint.Size, strings[i]);
            }
            Marshal.WriteIntPtr(table, argv.Length * nint.Size, 0);
            execv(strings[0], table);
            return Marshal.GetLastPInvokeError();
        }
        finally
        {
            foreach (var s in strings)
            {
                if (s != 0)
                    Marshal.FreeCoTaskMem(s);
            }
            Marshal.FreeHGlobal(table);
        }
    }
}
