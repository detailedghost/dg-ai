using System.Runtime.InteropServices;
using Dg.Daemon.Commands.Cli;

namespace Dg.Daemon.Tests.Commands;

public sealed class TerminalWidthsTests
{
    private const nuint LinuxSetWindowSize = 0x5414;
    private const nuint MacSetWindowSize = 0x80087467;

    [StructLayout(LayoutKind.Sequential)]
    private struct WinSize
    {
        public ushort Rows;
        public ushort Columns;
        public ushort PixelWidth;
        public ushort PixelHeight;
    }

    [DllImport("libc", EntryPoint = "openpty")]
    private static extern int OpenPty(out int master, out int slave, nint name, nint termios, nint winsize);

    [DllImport("libc", EntryPoint = "ioctl")]
    private static extern int SetSize(int fd, nuint request, ref WinSize size);

    [DllImport("libc", EntryPoint = "ioctl")]
    private static extern int SetSizeStackVariadic(int fd, nuint request, nint x2, nint x3, nint x4, nint x5, nint x6, nint x7, ref WinSize size);

    [DllImport("libc", EntryPoint = "close")]
    private static extern int Close(int fd);

    private static (int Master, int Slave) OpenSized(ushort columns)
    {
        Assert.Equal(0, OpenPty(out var master, out var slave, 0, 0, 0));
        var size = new WinSize { Rows = 24, Columns = columns };
        var request = OperatingSystem.IsMacOS() ? MacSetWindowSize : LinuxSetWindowSize;
        var result = OperatingSystem.IsMacOS() && RuntimeInformation.ProcessArchitecture == Architecture.Arm64
            ? SetSizeStackVariadic(master, request, 0, 0, 0, 0, 0, 0, ref size)
            : SetSize(master, request, ref size);
        Assert.Equal(0, result);
        return (master, slave);
    }

    [Fact]
    public void ColumnsOfDescriptor_TwoPtysOfDifferentSizes_ReportEachOwnWidthInOneProcess()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "pty descriptors are Unix only");
        var fds = new List<int>();
        try
        {
            var (masterA, slaveA) = OpenSized(40);
            fds.AddRange([masterA, slaveA]);
            var (masterB, slaveB) = OpenSized(120);
            fds.AddRange([masterB, slaveB]);

            Assert.Equal(40, TerminalWidths.ColumnsOfDescriptor(slaveA));
            Assert.Equal(120, TerminalWidths.ColumnsOfDescriptor(slaveB));
        }
        finally
        {
            foreach (var fd in fds)
                Close(fd);
        }
    }

    [Fact]
    public void ColumnsOfDescriptor_PtyWithZeroColumns_FallsBackTo80()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "pty descriptors are Unix only");
        var (master, slave) = OpenSized(0);
        try
        {
            Assert.Equal(80, TerminalWidths.ColumnsOfDescriptor(slave));
        }
        finally
        {
            Close(master);
            Close(slave);
        }
    }

    [Fact]
    public void ColumnsOfDescriptor_FileDescriptor_FallsBackTo80()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "file descriptors are Unix only");
        var path = Path.GetTempFileName();
        try
        {
            using var handle = File.OpenHandle(path);

            Assert.Equal(80, TerminalWidths.ColumnsOfDescriptor((int)handle.DangerousGetHandle()));
        }
        finally
        {
            File.Delete(path);
        }
    }

    [Fact]
    public void Read_StdoutAndStderrRedirected_GivesEightyForBoth()
    {
        Assert.True(Console.IsOutputRedirected);
        Assert.True(Console.IsErrorRedirected);

        Assert.Equal(new TerminalWidths(80, 80), TerminalWidths.Read());
    }
}
