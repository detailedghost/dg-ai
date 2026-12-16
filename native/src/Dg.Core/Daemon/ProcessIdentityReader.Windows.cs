using System.Buffers.Binary;
using System.Runtime.InteropServices;
using System.Runtime.Versioning;
using System.Text;

namespace Dg.Core.Daemon;

public static unsafe partial class ProcessIdentityReader
{
    private const uint ProcessQueryLimitedInformation = 0x1000;
    private const int ProcessCommandLineInformation = 60;
    private const long UnixEpochFileTime = 116_444_736_000_000_000;
    private const double FileTimeTicksPerMillisecond = 10_000;

    /// <summary>Splits a Windows command line with the CommandLineToArgvW rules.</summary>
    public static string[] ParseWindowsCommandLine(string text)
    {
        ArgumentNullException.ThrowIfNull(text);
        if (text.Length == 0)
            return [];
        var args = new List<string>();
        var builder = new StringBuilder();
        var i = 0;
        var quoted = false;
        for (; i < text.Length && (quoted || !IsBlank(text[i])); i++)
        {
            if (text[i] == '"')
                quoted = !quoted;
            else
                builder.Append(text[i]);
        }
        args.Add(builder.ToString());
        while (true)
        {
            while (i < text.Length && IsBlank(text[i]))
                i++;
            if (i >= text.Length)
                break;
            builder.Clear();
            quoted = false;
            while (i < text.Length && (quoted || !IsBlank(text[i])))
            {
                if (text[i] == '\\')
                {
                    var run = 0;
                    while (i < text.Length && text[i] == '\\')
                    {
                        run++;
                        i++;
                    }
                    if (i < text.Length && text[i] == '"')
                    {
                        builder.Append('\\', run / 2);
                        if (run % 2 == 1)
                        {
                            builder.Append('"');
                            i++;
                        }
                    }
                    else
                        builder.Append('\\', run);
                }
                else if (text[i] == '"')
                {
                    if (quoted && i + 1 < text.Length && text[i + 1] == '"')
                    {
                        builder.Append('"');
                        i += 2;
                    }
                    else
                    {
                        quoted = !quoted;
                        i++;
                    }
                }
                else
                    builder.Append(text[i++]);
            }
            args.Add(builder.ToString());
        }
        return [.. args];
    }

    public static double FileTimeToUnixMs(long fileTime) => (fileTime - UnixEpochFileTime) / FileTimeTicksPerMillisecond;

    /// <summary>Reads the UNICODE_STRING that heads a ProcessCommandLineInformation buffer placed at <paramref name="baseAddress"/>.</summary>
    public static string? CommandLineInformationText(ReadOnlySpan<byte> info, long baseAddress, int pointerSize)
    {
        if (pointerSize is not (4 or 8) || info.Length < pointerSize * 2)
            return null;
        var length = BinaryPrimitives.ReadUInt16LittleEndian(info);
        var pointer = pointerSize == 8
            ? BinaryPrimitives.ReadInt64LittleEndian(info[8..])
            : BinaryPrimitives.ReadUInt32LittleEndian(info[4..]);
        var offset = pointer - baseAddress;
        if (length % 2 != 0 || offset < pointerSize * 2 || offset > info.Length - length)
            return null;
        return Encoding.Unicode.GetString(info.Slice((int)offset, length));
    }

    private static bool IsBlank(char c) => c is ' ' or '\t';

    [SupportedOSPlatform("windows")]
    private static ProcessIdentity ReadWindows(int pid)
    {
        var handle = OpenProcess(ProcessQueryLimitedInformation, false, (uint)pid);
        if (handle == 0)
            return UnknownOrDead(pid);
        try
        {
            if (!GetProcessTimes(handle, out var creation, out _, out _, out _) || CommandLine(handle) is not { } text)
                return UnknownOrDead(pid);
            var args = ParseWindowsCommandLine(text);
            return args.Length == 0 ? new ProcessIdentity.Unknown() : new ProcessIdentity.Found(args, FileTimeToUnixMs(creation));
        }
        finally
        {
            CloseHandle(handle);
        }
    }

    [SupportedOSPlatform("windows")]
    private static string? CommandLine(nint handle)
    {
        uint needed = 0;
        _ = NtQueryInformationProcess(handle, ProcessCommandLineInformation, null, 0, &needed);
        if (needed == 0)
            return null;
        var buffer = new byte[needed];
        fixed (byte* start = buffer)
        {
            return NtQueryInformationProcess(handle, ProcessCommandLineInformation, start, needed, &needed) == 0
                ? CommandLineInformationText(buffer, (long)start, IntPtr.Size)
                : null;
        }
    }

    private static ProcessIdentity UnknownOrDead(int pid) =>
        ProcessSignals.IsAlive(pid, SystemProcessControl.Instance) ? new ProcessIdentity.Unknown() : new ProcessIdentity.Dead();

    [LibraryImport("kernel32.dll", SetLastError = true)]
    private static partial nint OpenProcess(uint access, [MarshalAs(UnmanagedType.Bool)] bool inheritHandle, uint processId);

    [LibraryImport("kernel32.dll", SetLastError = true)]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool GetProcessTimes(nint process, out long creation, out long exit, out long kernel, out long user);

    [LibraryImport("kernel32.dll")]
    [return: MarshalAs(UnmanagedType.Bool)]
    private static partial bool CloseHandle(nint handle);

    [LibraryImport("ntdll.dll")]
    private static partial int NtQueryInformationProcess(nint process, int informationClass, byte* information, uint length, uint* returnLength);
}
