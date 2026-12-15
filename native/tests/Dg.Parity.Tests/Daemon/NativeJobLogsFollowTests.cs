using System.Diagnostics;
using System.Text;
using static Dg.Parity.Tests.Daemon.JobVerbRig;

namespace Dg.Parity.Tests.Daemon;

[System.Runtime.Versioning.SupportedOSPlatform("linux")]
[System.Runtime.Versioning.SupportedOSPlatform("macos")]
public sealed class NativeJobLogsFollowTests
{
    private sealed class Follower : IDisposable
    {
        private readonly Process _process;
        private readonly StringBuilder _out = new();
        private readonly StringBuilder _err = new();

        public Follower(NativeHome home, params string[] extra)
        {
            var info = new ProcessStartInfo(home.Install)
            {
                WorkingDirectory = Path.GetDirectoryName(home.Install)!,
                UseShellExecute = false,
                RedirectStandardInput = true,
                RedirectStandardOutput = true,
                RedirectStandardError = true,
            };
            foreach (var arg in (string[])["job", "logs", "x", "-f", .. extra])
                info.ArgumentList.Add(arg);
            info.Environment.Clear();
            foreach (var (key, value) in EnvOf(home, NativeHome.FreePort(), native: true))
                info.Environment[key] = value;
            _process = Process.Start(info)!;
            _process.OutputDataReceived += (_, e) => Append(_out, e.Data);
            _process.ErrorDataReceived += (_, e) => Append(_err, e.Data);
            _process.BeginOutputReadLine();
            _process.BeginErrorReadLine();
        }

        public string Out => Snapshot(_out);

        public string Err => Snapshot(_err);

        public string[] Lines => Out.Length == 0 ? [] : Out.TrimEnd('\n').Split('\n');

        public async Task<int> InterruptAsync()
        {
            using var kill = Process.Start("kill", ["-INT", _process.Id.ToString(System.Globalization.CultureInfo.InvariantCulture)]);
            kill!.WaitForExit();
            await _process.WaitForExitAsync().WaitAsync(Limit);
            _process.WaitForExit();
            return _process.ExitCode;
        }

        public void Dispose()
        {
            if (!_process.HasExited)
                _process.Kill(entireProcessTree: true);
            _process.Dispose();
        }

        private static void Append(StringBuilder target, string? line)
        {
            if (line is null)
                return;
            lock (target)
                target.Append(line).Append('\n');
        }

        private static string Snapshot(StringBuilder source)
        {
            lock (source)
                return source.ToString();
        }
    }

    private static NativeHome Seeded()
    {
        var home = new NativeHome();
        Stamp(home);
        SeedConfig(home, h => new System.Text.Json.Nodes.JsonObject { ["x"] = Sleeper(h) });
        return home;
    }

    private static string[] Numbered(int count) => [.. Enumerable.Range(1, count).Select(n => $"line {n}")];

    [Fact]
    public async Task Follow_ExistingLog_PrintsTheTailThenEachNewLineAndExitsZeroOnSigint()
    {
        Linux();
        using var home = Seeded();
        var file = LogFile(home, "x");
        WriteLog(home, "x", string.Concat(Numbered(3).Select(line => $"{line}\n")));
        using var follower = new Follower(home);
        await WaitUntilAsync(() => follower.Out.Contains("line 3", StringComparison.Ordinal), "tail");

        File.AppendAllText(file, "fresh\n");
        await WaitUntilAsync(() => follower.Out.Contains("fresh", StringComparison.Ordinal), "appended line");
        var exit = await follower.InterruptAsync();

        Assert.Equal(0, exit);
        AssertNoJobShim(home);
        Assert.Equal([.. Numbered(3), "fresh"], follower.Lines);
    }

    [Fact]
    public async Task Follow_MissingLog_PrintsWaitingForThePathOnceThenTheFirstLinesWhenTheFileAppears()
    {
        Linux();
        using var home = Seeded();
        var file = LogFile(home, "x");
        using var follower = new Follower(home);
        await WaitUntilAsync(() => follower.Err.Contains($"waiting for {file}", StringComparison.Ordinal), "waiting line");
        await Task.Delay(1200, TestContext.Current.CancellationToken);

        WriteLog(home, "x", "first\nsecond\n");
        await WaitUntilAsync(() => follower.Out.Contains("second", StringComparison.Ordinal), "first lines");
        var exit = await follower.InterruptAsync();

        Assert.Equal(0, exit);
        AssertNoJobShim(home);
        Assert.Equal(1, follower.Err.Split($"waiting for {file}").Length - 1);
        Assert.Equal(["first", "second"], follower.Lines);
    }

    [Fact]
    public async Task Follow_LogTruncatedInPlace_ContinuesWithTheLinesWrittenAfterTheCut()
    {
        Linux();
        using var home = Seeded();
        var file = LogFile(home, "x");
        WriteLog(home, "x", string.Concat(Numbered(5).Select(line => $"{line}\n")));
        using var follower = new Follower(home);
        await WaitUntilAsync(() => follower.Out.Contains("line 5", StringComparison.Ordinal), "tail");

        using (var stream = new FileStream(file, FileMode.Truncate, FileAccess.Write, FileShare.ReadWrite))
            stream.SetLength(0);
        File.AppendAllText(file, "after cut\n");
        await WaitUntilAsync(() => follower.Out.Contains("after cut", StringComparison.Ordinal), "line after the cut");
        var exit = await follower.InterruptAsync();

        Assert.Equal(0, exit);
        AssertNoJobShim(home);
        Assert.Equal([.. Numbered(5), "after cut"], follower.Lines);
    }

    [Fact]
    public async Task Follow_LogRotatedToANewFile_ReadsTheNewFileFromItsStart()
    {
        Linux();
        using var home = Seeded();
        var file = LogFile(home, "x");
        WriteLog(home, "x", "old one\nold two\n");
        using var follower = new Follower(home);
        await WaitUntilAsync(() => follower.Out.Contains("old two", StringComparison.Ordinal), "tail");

        File.Move(file, $"{file}.1");
        File.WriteAllText(file, "new one\nnew two\n");
        await WaitUntilAsync(() => follower.Out.Contains("new two", StringComparison.Ordinal), "rotated lines");
        var exit = await follower.InterruptAsync();

        Assert.Equal(0, exit);
        AssertNoJobShim(home);
        Assert.Equal(["old one", "old two", "new one", "new two"], follower.Lines);
    }

    [Fact]
    public async Task Follow_LastLineWithNoNewline_IsPrintedOnceWhenItsNewlineArrives()
    {
        Linux();
        using var home = Seeded();
        var file = LogFile(home, "x");
        WriteLog(home, "x", "one\npart");
        using var follower = new Follower(home);
        await WaitUntilAsync(() => follower.Out.Contains("one", StringComparison.Ordinal), "complete line");
        await Task.Delay(1200, TestContext.Current.CancellationToken);
        Assert.DoesNotContain("part", follower.Out, StringComparison.Ordinal);

        File.AppendAllText(file, "ial\n");
        await WaitUntilAsync(() => follower.Out.Contains("partial", StringComparison.Ordinal), "joined line");
        await Task.Delay(1200, TestContext.Current.CancellationToken);
        var exit = await follower.InterruptAsync();

        Assert.Equal(0, exit);
        AssertNoJobShim(home);
        Assert.Equal(["one", "partial"], follower.Lines);
    }
}
