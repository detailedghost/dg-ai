using System.Diagnostics;
using System.Globalization;
using Dg.Core.Daemon;

namespace Dg.Core.Tests.Daemon;

public sealed class ProcessIdentityTests
{
    private const int StartTimeFieldIndex = 19;

    private static string StatLine(string command, string state, long startTicks)
    {
        var fields = new List<string> { state };
        fields.AddRange(Enumerable.Repeat("0", StartTimeFieldIndex - 1));
        fields.Add(startTicks.ToString(CultureInfo.InvariantCulture));
        fields.AddRange(["0", "0"]);
        return $"1234 ({command}) {string.Join(' ', fields)}";
    }

    [Fact]
    public void ParseProcCmdline_SplitsOnNulAndDropsEmptyParts()
    {
        Assert.Equal(["/opt/dg", "daemon", "serve"], ProcessIdentityReader.ParseProcCmdline("/opt/dg\0daemon\0\0serve\0"));
    }

    [Fact]
    public void ParseProcCmdline_EmptyText_GivesNoArguments()
    {
        Assert.Empty(ProcessIdentityReader.ParseProcCmdline(""));
    }

    [Fact]
    public void ParsePsCommand_SplitsOnAnyWhitespaceRunAndDropsEmptyParts()
    {
        Assert.Equal(["/opt/dg", "daemon", "serve"], ProcessIdentityReader.ParsePsCommand("  /opt/dg \tdaemon  serve\n"));
    }

    [Fact]
    public void ProcStartMs_AddsTheStartTicksAtOneHundredPerSecondToTheBootTime()
    {
        var stat = StatLine("dg", "S", 150_000);

        var startMs = ProcessIdentityReader.ProcStartMs(stat, "cpu  1 2 3\nbtime 1700000000\nprocesses 5\n");

        Assert.Equal(1_700_000_000_000d + 1_500_000d, startMs);
    }

    [Fact]
    public void ProcStartMs_CommandNameHoldingParentheses_ReadsTheFieldsAfterTheLastClosingParenthesis()
    {
        var stat = StatLine("a) S (b", "S", 100);

        var startMs = ProcessIdentityReader.ProcStartMs(stat, "btime 10\n");

        Assert.Equal(10_000d + 1_000d, startMs);
    }

    [Theory]
    [InlineData("1234 no parenthesis", "btime 10\n")]
    [InlineData("1234 (dg) S 0 0", "btime 10\n")]
    [InlineData("", "btime 10\n")]
    public void ProcStartMs_MalformedStat_IsNull(string stat, string procStat)
    {
        Assert.Null(ProcessIdentityReader.ProcStartMs(stat, procStat));
    }

    [Theory]
    [InlineData("cpu 1 2 3\nprocesses 5\n")]
    [InlineData("btime soon\n")]
    [InlineData("")]
    public void ProcStartMs_NoUsableBootTime_IsNull(string procStat)
    {
        Assert.Null(ProcessIdentityReader.ProcStartMs(StatLine("dg", "S", 100), procStat));
    }

    [Fact]
    public void ParsePsStart_ReadsAnLstartLineAsLocalTime()
    {
        var expected = new DateTimeOffset(new DateTime(2026, 11, 6, 10, 0, 0, DateTimeKind.Local)).ToUnixTimeMilliseconds();

        var startMs = ProcessIdentityReader.ParsePsStart("Fri Nov  6 10:00:00 2026\n");

        Assert.Equal((double)expected, startMs);
    }

    [Theory]
    [InlineData("")]
    [InlineData("not a date")]
    public void ParsePsStart_TextThatIsNoDate_IsNull(string text)
    {
        Assert.Null(ProcessIdentityReader.ParsePsStart(text));
    }

    [Fact]
    public void Read_ThisProcessOnLinux_FindsItsArgumentsAndAStartInThePast()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the /proc reader is Linux only");

        var identity = ProcessIdentityReader.Read(Environment.ProcessId);

        var found = Assert.IsType<ProcessIdentity.Found>(identity);
        Assert.NotEmpty(found.Args);
        Assert.InRange(found.StartMs, 1d, DateTimeOffset.UtcNow.ToUnixTimeMilliseconds());
    }

    [Fact]
    public void Read_PidOfAChildThatExited_IsDead()
    {
        Assert.SkipUnless(OperatingSystem.IsLinux(), "the /proc reader is Linux only");
        using var child = System.Diagnostics.Process.Start(new ProcessStartInfo("true") { UseShellExecute = false })!;
        var pid = child.Id;
        child.WaitForExit();

        Assert.IsType<ProcessIdentity.Dead>(ProcessIdentityReader.Read(pid));
    }

    [Theory]
    [InlineData(0)]
    [InlineData(-5)]
    public void Read_PidThatIsNotPositive_IsUnknown(int pid)
    {
        Assert.IsType<ProcessIdentity.Unknown>(ProcessIdentityReader.Read(pid));
    }
}
