using System.Diagnostics;
using System.Runtime.Versioning;
using System.Text;
using Dg.Core.Process;

namespace Dg.Core.Tests.Process;

public sealed class ProcessLauncherCaptureTests
{
    private static readonly TimeSpan Generous = TimeSpan.FromSeconds(20);

    private static ProcessStart Sh(string script) => new("sh", ["-c", script]);

    private static string Text(ReadOnlyMemory<byte> bytes) => Encoding.UTF8.GetString(bytes.Span);

    [Fact]
    public void Capture_ChildWritesBothStreams_ReturnsEachWithStatusZero()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("printf out; printf err >&2"), Generous);

        Assert.Equal(0, result.Status);
        Assert.False(result.TimedOut);
        Assert.True(result.Drained);
        Assert.Equal("out", Text(result.Stdout));
        Assert.Equal("err", Text(result.Stderr));
    }

    [Fact]
    public void Capture_ChildThatExitsWithoutReadingItsStdin_ReturnsItsStatusAndStderr()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var unread = new string('x', 1 << 20);

        var result = ProcessLauncher.Capture(
            new ProcessStart("sh", ["-c", "printf oops >&2; exit 3"]) { Stdin = StdinMode.Text, StdinText = unread },
            Generous
        );

        Assert.Equal(3, result.Status);
        Assert.False(result.TimedOut);
        Assert.Equal("oops", Text(result.Stderr));
    }

    [Fact]
    public void Capture_StdoutPastItsCap_KillsTheGroupKeepsTheCapAndIsNotATimeout()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("while :; do printf aaaaaaaaaaaaaaaa; done"), Generous, 1024, 1024);

        Assert.True(result.Overflowed);
        Assert.False(result.TimedOut);
        Assert.Equal(1024, result.Stdout.Length);
    }

    [Fact]
    public void Capture_StderrPastItsCap_KeepsTheCapAndLetsTheChildFinish()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("head -c 5000 /dev/zero >&2; printf done"), Generous, 1024, 100);

        Assert.False(result.Overflowed);
        Assert.Equal(0, result.Status);
        Assert.Equal(100, result.Stderr.Length);
        Assert.Equal("done", Text(result.Stdout));
    }

    [Fact]
    public void Capture_ChildEchoesBinaryOutput_KeepsExactBytes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh(@"printf '\000\377\n'"), Generous);

        Assert.Equal(new byte[] { 0x00, 0xff, 0x0a }, result.Stdout.ToArray());
    }

    [Fact]
    public void Capture_NonZeroExit_ReturnsTheStatusInsteadOfThrowing()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("exit 7"), Generous);

        Assert.Equal(7, result.Status);
        Assert.False(result.TimedOut);
    }

    [Fact]
    public void Capture_ProgramMissing_ThrowsProcessLaunchException()
    {
        var start = new ProcessStart(Path.Combine(Path.GetTempPath(), "dg-no-such-program-" + Guid.NewGuid().ToString("N")), []);

        Assert.Throws<ProcessLaunchException>(() => ProcessLauncher.Capture(start, Generous));
    }

    [Fact]
    public void Capture_ChildPassesItsTimeout_KillsItAndReturnsSignalStatusWithTheOutputSoFar()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var clock = Stopwatch.StartNew();

        var result = ProcessLauncher.Capture(Sh("printf partial; exec sleep 60"), TimeSpan.FromMilliseconds(700));

        Assert.True(result.TimedOut);
        Assert.Contains(result.Status, new[] { 128 + 15, 128 + 9 });
        Assert.Equal("partial", Text(result.Stdout));
        Assert.True(clock.Elapsed < TimeSpan.FromSeconds(15));
    }

    [Fact]
    public async Task Capture_TimeoutWithGrandchild_KillsTheWholeGroup()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("sleep 60 & echo $!; wait"), TimeSpan.FromMilliseconds(700));

        Assert.True(result.TimedOut);
        var grandchild = int.Parse(Text(result.Stdout).Trim(), System.Globalization.CultureInfo.InvariantCulture);
        Assert.True(await ProcessLiveness.BecomesDeadAsync(grandchild, Generous));
    }

    [Fact]
    public void Capture_ChildExitsInTimeButAGrandchildKeepsThePipeOpen_ReturnsAfterThePipeCloseGrace()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var clock = Stopwatch.StartNew();

        var result = ProcessLauncher.Capture(Sh("echo done; sleep 8 &"), Generous);

        Assert.False(result.TimedOut);
        Assert.Equal(0, result.Status);
        Assert.Equal("done\n", Text(result.Stdout));
        Assert.False(result.Drained);
        Assert.InRange(clock.Elapsed, TimeSpan.Zero, TimeSpan.FromSeconds(6));
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Capture_ProgramNameWithAPlantedFileInTheCwd_RunsTheProgramFromPath()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var cwd = Directory.CreateTempSubdirectory("dg-capture-cwd-");
        var bin = Directory.CreateTempSubdirectory("dg-capture-bin-");
        try
        {
            var name = "dg-planted-" + Guid.NewGuid().ToString("N");
            Plant(Path.Combine(cwd.FullName, name), "echo from-cwd");
            Plant(Path.Combine(bin.FullName, name), "echo from-path");
            var start = new ProcessStart(name, [])
            {
                Cwd = cwd.FullName,
                Environment = new Dictionary<string, string?>
                {
                    ["PATH"] = bin.FullName,
                    ["DOTNET_ROOT"] = Environment.GetEnvironmentVariable("DOTNET_ROOT"),
                    ["HOME"] = Environment.GetEnvironmentVariable("HOME"),
                },
            };

            var result = ProcessLauncher.Capture(start, Generous);

            Assert.Equal("from-path\n", Text(result.Stdout));
        }
        finally
        {
            cwd.Delete(recursive: true);
            bin.Delete(recursive: true);
        }
    }

    [Fact]
    public void Capture_CwdAndEnvironment_AreAppliedToTheChild()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        var cwd = Directory.CreateTempSubdirectory("dg-capture-env-");
        try
        {
            var start = Sh("pwd; printf %s \"$DG_CAPTURE_PROBE\"") with
            {
                Cwd = cwd.FullName,
                Environment = new Dictionary<string, string?>
                {
                    ["PATH"] = Environment.GetEnvironmentVariable("PATH"),
                    ["DOTNET_ROOT"] = Environment.GetEnvironmentVariable("DOTNET_ROOT"),
                    ["HOME"] = Environment.GetEnvironmentVariable("HOME"),
                    ["DG_CAPTURE_PROBE"] = "probe-value",
                },
            };

            var result = ProcessLauncher.Capture(start, Generous);

            var lines = Text(result.Stdout).Split('\n');
            Assert.Equal(cwd.Name, Path.GetFileName(lines[0]));
            Assert.Equal("probe-value", lines[1]);
        }
        finally
        {
            cwd.Delete(recursive: true);
        }
    }

    [UnsupportedOSPlatform("windows")]
    private static void Plant(string path, string body)
    {
        File.WriteAllText(path, $"#!/bin/sh\n{body}\n");
        File.SetUnixFileMode(path, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
    }

    [Fact]
    public void Capture_NonZeroExitWithOutput_ReturnsBothTheStatusAndTheOutput()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("printf partial; printf oops >&2; exit 3"), Generous);

        Assert.Equal(3, result.Status);
        Assert.False(result.TimedOut);
        Assert.Equal("partial", Text(result.Stdout));
        Assert.Equal("oops", Text(result.Stderr));
    }

    [Fact]
    public void Capture_ChildKilledBySignalWithoutATimeout_ReturnsStatus128PlusSignalAndNotTimedOut()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");

        var result = ProcessLauncher.Capture(Sh("kill -9 $$"), Generous);

        Assert.Equal(137, result.Status);
        Assert.False(result.TimedOut);
    }

    [Fact]
    public void Capture_OutputLargerThanThePipeBuffer_IsReadInFullOnBothStreams()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "needs a POSIX shell");
        const int count = 300_000;

        var result = ProcessLauncher.Capture(
            Sh($"head -c {count} /dev/zero | tr '\\0' a; head -c {count} /dev/zero | tr '\\0' b >&2"),
            Generous
        );

        Assert.Equal(0, result.Status);
        Assert.Equal(count, result.Stdout.Length);
        Assert.Equal(count, result.Stderr.Length);
        Assert.All(result.Stdout.ToArray(), b => Assert.Equal((byte)'a', b));
        Assert.All(result.Stderr.ToArray(), b => Assert.Equal((byte)'b', b));
    }

    [Fact]
    public void Capture_ProgramPathIsADirectory_ThrowsProcessLaunchException()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "POSIX exec semantics");
        var directory = Directory.CreateTempSubdirectory("dg-capture-dir-").FullName;
        try
        {
            Assert.Throws<ProcessLaunchException>(() => ProcessLauncher.Capture(new ProcessStart(directory, []), Generous));
        }
        finally
        {
            Directory.Delete(directory);
        }
    }
}
