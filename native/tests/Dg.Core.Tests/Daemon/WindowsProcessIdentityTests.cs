using System.Buffers.Binary;
using System.Text;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class WindowsProcessIdentityTests
{
    private const long UnixEpochFileTime = 116_444_736_000_000_000;
    private const long BaseAddress = 0x7FF6_0000_1000;

    private static byte[] CommandLineInformation(string text, int pointerSize, long baseAddress, int? declaredBytes = null, long? pointer = null)
    {
        var header = pointerSize * 2;
        var payload = Encoding.Unicode.GetBytes(text);
        var buffer = new byte[header + payload.Length];
        BinaryPrimitives.WriteUInt16LittleEndian(buffer, (ushort)(declaredBytes ?? payload.Length));
        BinaryPrimitives.WriteUInt16LittleEndian(buffer.AsSpan(2), (ushort)payload.Length);
        var target = pointer ?? baseAddress + header;
        if (pointerSize == 8)
            BinaryPrimitives.WriteInt64LittleEndian(buffer.AsSpan(8), target);
        else
            BinaryPrimitives.WriteUInt32LittleEndian(buffer.AsSpan(4), (uint)target);
        payload.CopyTo(buffer, header);
        return buffer;
    }

    [Fact]
    public void ParseWindowsCommandLine_QuotedProgramPathWithSpaces_GivesTheProgramAndEachArgument()
    {
        Assert.Equal(
            [@"C:\Program Files\dg\dg.exe", "daemon", "serve"],
            ProcessIdentityReader.ParseWindowsCommandLine("\"C:\\Program Files\\dg\\dg.exe\" daemon  \tserve")
        );
    }

    [Fact]
    public void ParseWindowsCommandLine_BackslashesInTheProgramName_StayLiteralAndQuotesOnlyToggle()
    {
        Assert.Equal([@"C:\a\b", "c"], ProcessIdentityReader.ParseWindowsCommandLine("\"C:\\a\\\"b c"));
    }

    [Theory]
    [InlineData("p a\\\\\\\"b", "a\\\"b")]
    [InlineData("p a\\\\b", "a\\\\b")]
    [InlineData("p \"a b\"", "a b")]
    [InlineData("p \"a\\\\\"", "a\\")]
    [InlineData("p \"a\"\"b\"", "a\"b")]
    [InlineData("p \"\"", "")]
    public void ParseWindowsCommandLine_ArgumentAfterTheProgram_FollowsTheBackslashAndQuoteRules(string text, string expected)
    {
        Assert.Equal(["p", expected], ProcessIdentityReader.ParseWindowsCommandLine(text));
    }

    [Fact]
    public void ParseWindowsCommandLine_EmptyText_GivesNoArguments()
    {
        Assert.Empty(ProcessIdentityReader.ParseWindowsCommandLine(""));
    }

    [Theory]
    [InlineData(UnixEpochFileTime, 0d)]
    [InlineData(UnixEpochFileTime + 10_000, 1d)]
    [InlineData(UnixEpochFileTime + 17_000_000_000_000_000 + 5_000, 1_700_000_000_000.5d)]
    public void FileTimeToUnixMs_CountsHundredNanosecondTicksFrom1601(long fileTime, double expected)
    {
        Assert.Equal(expected, ProcessIdentityReader.FileTimeToUnixMs(fileTime));
    }

    [Theory]
    [InlineData(8)]
    [InlineData(4)]
    public void CommandLineInformationText_StringAfterTheHeader_IsDecodedFromUtf16(int pointerSize)
    {
        var baseAddress = pointerSize == 8 ? BaseAddress : 0x0040_1000;
        var info = CommandLineInformation("\"C:\\dg\\dg.exe\" daemon serve", pointerSize, baseAddress);

        Assert.Equal("\"C:\\dg\\dg.exe\" daemon serve", ProcessIdentityReader.CommandLineInformationText(info, baseAddress, pointerSize));
    }

    [Fact]
    public void CommandLineInformationText_PointerOutsideTheBuffer_IsNull()
    {
        var info = CommandLineInformation("dg daemon serve", 8, BaseAddress, pointer: BaseAddress + 4096);

        Assert.Null(ProcessIdentityReader.CommandLineInformationText(info, BaseAddress, 8));
    }

    [Fact]
    public void CommandLineInformationText_LengthPastTheBufferEnd_IsNull()
    {
        var info = CommandLineInformation("dg", 8, BaseAddress, declaredBytes: 400);

        Assert.Null(ProcessIdentityReader.CommandLineInformationText(info, BaseAddress, 8));
    }

    [Fact]
    public void CommandLineInformationText_BufferShorterThanTheHeader_IsNull()
    {
        Assert.Null(ProcessIdentityReader.CommandLineInformationText(new byte[6], BaseAddress, 8));
    }

    [Fact]
    public void Classify_WindowsDaemonServeStartedBeforeThePidFile_IsOurs()
    {
        var args = ProcessIdentityReader.ParseWindowsCommandLine("\"C:\\Users\\me\\.dg\\bin\\dg.exe\" daemon serve");
        var startMs = ProcessIdentityReader.FileTimeToUnixMs(UnixEpochFileTime + 17_000_000_000_000_000);

        Assert.Equal(DaemonOwnership.Ours, LegacyDaemonIdentity.Classify(new ProcessIdentity.Found(args, startMs), 1_700_000_001_000));
    }

    [Fact]
    public void Classify_WindowsProcessThatIsNoDaemonServe_IsForeign()
    {
        var args = ProcessIdentityReader.ParseWindowsCommandLine("\"C:\\Windows\\notepad.exe\" daemon serve.txt");
        var startMs = ProcessIdentityReader.FileTimeToUnixMs(UnixEpochFileTime + 17_000_000_000_000_000);

        Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Classify(new ProcessIdentity.Found(args, startMs), 1_700_000_001_000));
    }

    [Fact]
    public void Classify_WindowsDaemonServeStartedMoreThanTwoSecondsAfterThePidFile_IsForeign()
    {
        var args = ProcessIdentityReader.ParseWindowsCommandLine("C:\\dg\\dg.exe daemon serve");
        var startMs = ProcessIdentityReader.FileTimeToUnixMs(UnixEpochFileTime + 17_000_000_030_000_000);

        Assert.Equal(DaemonOwnership.Foreign, LegacyDaemonIdentity.Classify(new ProcessIdentity.Found(args, startMs), 1_700_000_000_000));
    }

    [Fact]
    public void Read_ThisProcessOnWindows_FindsItsArgumentsAndItsStartTime()
    {
        Assert.SkipUnless(OperatingSystem.IsWindows(), "the process handle reader is Windows only");
        using var self = System.Diagnostics.Process.GetCurrentProcess();
        var expected = new DateTimeOffset(self.StartTime.ToUniversalTime()).ToUnixTimeMilliseconds();

        var identity = ProcessIdentityReader.Read(Environment.ProcessId);

        var found = Assert.IsType<ProcessIdentity.Found>(identity);
        Assert.NotEmpty(found.Args);
        Assert.InRange(found.StartMs, expected - 1, expected + 1);
    }
}
