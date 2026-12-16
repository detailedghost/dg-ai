using System.Diagnostics;
using System.Runtime.InteropServices;

namespace Dg.Core.Process;

public static partial class ProcessLauncher
{
    private const uint HandleFlagInherit = 1;
    private static readonly int[] StdHandleIds = [-10, -11, -12];
    private static readonly Lock InheritGate = new();

    private static System.Diagnostics.Process LaunchWithoutInheritedStdHandles(ProcessStartInfo info)
    {
        lock (InheritGate)
        {
            var cleared = new List<nint>(StdHandleIds.Length);
            foreach (var id in StdHandleIds)
            {
                var handle = GetStdHandle(id);
                if (handle is 0 or -1)
                    continue;
                if (GetHandleInformation(handle, out var flags) && (flags & HandleFlagInherit) != 0 && SetHandleInformation(handle, HandleFlagInherit, 0))
                    cleared.Add(handle);
            }
            try
            {
                return Launch(info);
            }
            finally
            {
                foreach (var handle in cleared)
                    SetHandleInformation(handle, HandleFlagInherit, HandleFlagInherit);
            }
        }
    }

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool CancelIoEx(SafeHandle handle, nint overlapped);

    [LibraryImport("kernel32.dll")]
    private static partial nint GetStdHandle(int id);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetHandleInformation(nint handle, out uint flags);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool SetHandleInformation(nint handle, uint mask, uint flags);
}
