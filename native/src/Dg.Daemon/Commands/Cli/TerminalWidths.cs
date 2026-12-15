using System.Runtime.InteropServices;

namespace Dg.Daemon.Commands.Cli;

/// <summary>The help width of stdout and of stderr: the terminal columns when that stream is a terminal, else 80.</summary>
public sealed partial record TerminalWidths(int Stdout, int Stderr)
{
    private const int Fallback = 80;
    private const int StdoutFd = 1;
    private const int StderrFd = 2;
    private const int StdOutputHandle = -11;
    private const int StdErrorHandle = -12;
    private const nuint LinuxGetWindowSize = 0x5413;
    private const nuint MacGetWindowSize = 0x40087468;

    public static TerminalWidths Default { get; } = new(Fallback, Fallback);

    public static TerminalWidths Read() =>
        OperatingSystem.IsWindows()
            ? new(WindowsColumns(StdOutputHandle), WindowsColumns(StdErrorHandle))
            : new(ColumnsOfDescriptor(StdoutFd), ColumnsOfDescriptor(StderrFd));

    internal static int ColumnsOfDescriptor(int fd)
    {
        if (OperatingSystem.IsWindows())
            return Fallback;
        try
        {
            if (isatty(fd) != 1)
                return Fallback;
            WindowSize size;
            var result = OperatingSystem.IsMacOS() ? MacWindowSize(fd, out size) : ioctl(fd, LinuxGetWindowSize, out size);
            return result == 0 && size.Columns > 0 ? size.Columns : Fallback;
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException)
        {
            return Fallback;
        }
    }

    private static int MacWindowSize(int fd, out WindowSize size) =>
        RuntimeInformation.ProcessArchitecture == Architecture.Arm64
            ? ioctlStackVariadic(fd, MacGetWindowSize, 0, 0, 0, 0, 0, 0, out size)
            : ioctl(fd, MacGetWindowSize, out size);

    private static int WindowsColumns(int stdHandle)
    {
        try
        {
            var handle = GetStdHandle(stdHandle);
            if (handle is 0 or -1 || !GetConsoleMode(handle, out _) || !GetConsoleScreenBufferInfo(handle, out var info))
                return Fallback;
            var width = info.WindowRight - info.WindowLeft + 1;
            return width > 0 ? width : Fallback;
        }
        catch (Exception ex) when (ex is DllNotFoundException or EntryPointNotFoundException)
        {
            return Fallback;
        }
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct WindowSize
    {
        public ushort Rows;
        public ushort Columns;
        public ushort PixelWidth;
        public ushort PixelHeight;
    }

    [StructLayout(LayoutKind.Sequential)]
    private struct ConsoleScreenBufferInfo
    {
        public short SizeX;
        public short SizeY;
        public short CursorX;
        public short CursorY;
        public ushort Attributes;
        public short WindowLeft;
        public short WindowTop;
        public short WindowRight;
        public short WindowBottom;
        public short MaximumX;
        public short MaximumY;
    }

    [LibraryImport("libc", EntryPoint = "isatty")]
    private static partial int isatty(int fd);

    [LibraryImport("libc", EntryPoint = "ioctl")]
    private static partial int ioctl(int fd, nuint request, out WindowSize size);

    /// <summary>Apple arm64 passes variadic arguments on the stack, so six register fillers put the pointer there.</summary>
    [LibraryImport("libc", EntryPoint = "ioctl")]
    private static partial int ioctlStackVariadic(int fd, nuint request, nint x2, nint x3, nint x4, nint x5, nint x6, nint x7, out WindowSize size);

    [LibraryImport("kernel32.dll")]
    private static partial nint GetStdHandle(int stdHandle);

    [LibraryImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetConsoleMode(nint handle, out uint mode);

    [LibraryImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetConsoleScreenBufferInfo(nint handle, out ConsoleScreenBufferInfo info);
}
