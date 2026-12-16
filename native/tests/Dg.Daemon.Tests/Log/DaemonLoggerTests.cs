using System.Diagnostics;
using System.Runtime.Versioning;
using System.Globalization;
using System.Text;
using System.Text.RegularExpressions;
using Dg.Core.Redact;
using Dg.Daemon.Log;

namespace Dg.Daemon.Tests.Log;

[Collection(SharedSecretRegistryCollection.Name)]
public sealed partial class DaemonLoggerTests : IDisposable
{
    private const string Token = "daemon-log-token-must-stay-out";
    private const string Email = "logs@example.com";

    private readonly string _root = Directory.CreateTempSubdirectory("dg-daemon-log-").FullName;

    public DaemonLoggerTests() => SecretRegistry.Default.Clear();

    public void Dispose()
    {
        SecretRegistry.Default.Clear();
        if (!OperatingSystem.IsWindows())
            File.SetUnixFileMode(_root, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        foreach (var directory in Directory.GetDirectories(_root))
        {
            if (!OperatingSystem.IsWindows())
                File.SetUnixFileMode(directory, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        }
        Directory.Delete(_root, recursive: true);
    }

    private string LogDir => Path.Combine(_root, "log");

    private static ManualTime At(string utc) => new(DateTimeOffset.Parse(utc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal));

    private static string Stamp(DateTimeOffset at) => at.UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private string SeedLog(DateTimeOffset at)
    {
        var name = $"daemon-{Stamp(at)}.log";
        File.WriteAllText(Path.Combine(LogDir, name), $"{Stamp(at)} seeded\n");
        return name;
    }

    private string[] Names() => Directory.GetFiles(LogDir).Select(path => Path.GetFileName(path)).Order(StringComparer.Ordinal).ToArray();

    [GeneratedRegex(@"^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z \[(info|warn|error)\] .*\n$")]
    private static partial Regex LineShape();

    [Fact]
    public async Task Error_TokenEmailAndBootstrapUrl_AreRedactedBeforeTheyReachDisk()
    {
        SecretRegistry.Default.Note(Token);
        var time = At("2026-03-14T09:00:00.000Z");
        var logger = new DaemonLogger(LogDir, time);

        logger.Error($"session failed token {Token} for {Email} http://127.0.0.1:9/start#_chat={Token} Authorization: Bearer {Token}");
        await logger.FlushAsync();

        var text = File.ReadAllText(DaemonLogger.FileFor(LogDir, time.GetUtcNow()));
        Assert.DoesNotContain(Token, text, StringComparison.Ordinal);
        Assert.DoesNotContain(Email, text, StringComparison.Ordinal);
        Assert.Contains("[redacted]", text, StringComparison.Ordinal);
    }

    [Fact]
    public async Task Write_EachLevel_WritesIsoTimestampWithMillisecondsLevelAndRedactedTextPerLine()
    {
        var time = At("2026-03-14T09:05:06.789Z");
        var logger = new DaemonLogger(LogDir, time);

        logger.Info("first line");
        logger.Warn("second Bearer abcdef123456");
        logger.Error("third");
        await logger.FlushAsync();

        var text = File.ReadAllText(Path.Combine(LogDir, "daemon-2026-03-14.log"));
        Assert.Equal(
            "2026-03-14T09:05:06.789Z [info] first line\n2026-03-14T09:05:06.789Z [warn] second Bearer [redacted]\n2026-03-14T09:05:06.789Z [error] third\n",
            text
        );
        foreach (var line in text.Split('\n', StringSplitOptions.RemoveEmptyEntries))
            Assert.Matches(LineShape(), line + "\n");
    }

    [Fact]
    public async Task Write_NonAsciiMessage_IsWrittenAsUtf8WithoutByteOrderMark()
    {
        var time = At("2026-03-14T09:00:00.000Z");
        var logger = new DaemonLogger(LogDir, time);

        logger.Info("é 😀");
        await logger.FlushAsync();

        var bytes = File.ReadAllBytes(Path.Combine(LogDir, "daemon-2026-03-14.log"));
        Assert.Equal(Encoding.UTF8.GetBytes("2026-03-14T09:00:00.000Z [info] é 😀\n"), bytes);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public void Create_OnConstruction_MakesTodaysFileAndTheDirectoryWithPrivateModes()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        var time = At("2026-03-14T09:00:00.000Z");

        _ = new DaemonLogger(LogDir, time);

        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite, File.GetUnixFileMode(Path.Combine(LogDir, "daemon-2026-03-14.log")));
        Assert.Equal(UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute, File.GetUnixFileMode(LogDir));
    }

    [Fact]
    public async Task Create_WritesIntoAFileNamedForTodayNotOneSharedFile()
    {
        var time = At("2026-03-14T09:00:00.000Z");

        var logger = new DaemonLogger(LogDir, time);
        logger.Info("first line");
        await logger.FlushAsync();

        Assert.True(File.Exists(Path.Combine(LogDir, "daemon-2026-03-14.log")));
    }

    [Fact]
    public void FileFor_UtcInstant_UsesTheUtcDayStamp()
    {
        var late = new DateTimeOffset(2026, 3, 14, 23, 30, 0, TimeSpan.FromHours(-5));

        Assert.Equal(Path.Combine(LogDir, "daemon-2026-03-15.log"), DaemonLogger.FileFor(LogDir, late));
    }

    [Fact]
    public void Prune_ExactlyTheRetentionWindow_KeepsTodayAndSixDaysBeforeAndDeletesOlder()
    {
        var now = DateTimeOffset.Parse("2026-03-14T09:00:00.000Z", CultureInfo.InvariantCulture);
        _ = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        var kept = Enumerable.Range(0, DaemonLogger.RetentionDays).Select(days => SeedLog(now.AddDays(-days))).ToArray();
        var expired = new[] { DaemonLogger.RetentionDays, DaemonLogger.RetentionDays + 5, 400 }.Select(days => SeedLog(now.AddDays(-days))).ToArray();

        var removed = DaemonLogger.Prune(LogDir, now);

        Assert.Equal(expired.Order(StringComparer.Ordinal), removed.Order(StringComparer.Ordinal));
        Assert.Equal(kept.Order(StringComparer.Ordinal), Names());
        Assert.Equal(7, DaemonLogger.RetentionDays);
    }

    [Fact]
    public async Task Write_DayTurns_RollsToANewFileAndLeavesYesterdayIntact()
    {
        var time = At("2026-03-14T23:59:59.000Z");
        var logger = new DaemonLogger(LogDir, time);

        logger.Info("late yesterday");
        time.Set("2026-03-15T00:00:01.000Z");
        logger.Info("early today");
        await logger.FlushAsync();

        Assert.Contains("late yesterday", File.ReadAllText(Path.Combine(LogDir, "daemon-2026-03-14.log")), StringComparison.Ordinal);
        Assert.Contains("early today", File.ReadAllText(Path.Combine(LogDir, "daemon-2026-03-15.log")), StringComparison.Ordinal);
    }

    [Fact]
    public async Task Write_DayTurns_PrunesSoALongLivedDaemonNeverOutgrowsTheWindow()
    {
        var time = At("2026-03-14T09:00:00.000Z");
        var logger = new DaemonLogger(LogDir, time);
        var doomed = SeedLog(time.GetUtcNow().AddDays(-6));

        time.Set("2026-03-15T09:00:00.000Z");
        logger.Info("next day");
        await logger.FlushAsync();

        Assert.DoesNotContain(doomed, Names());
    }

    [Fact]
    public void Prune_FilesThatAreNotDatedDaemonLogs_AreLeftAlone()
    {
        var now = DateTimeOffset.Parse("2026-03-14T09:00:00.000Z", CultureInfo.InvariantCulture);
        _ = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        File.WriteAllText(Path.Combine(LogDir, "notes.txt"), "keep me");
        File.WriteAllText(Path.Combine(LogDir, "daemon.log"), "legacy, undated");
        File.WriteAllText(Path.Combine(LogDir, "daemon-2020-01-01.log.1"), "rotated copy");
        File.WriteAllText(Path.Combine(LogDir, "daemon-2020-1-1.log"), "short stamp");
        File.WriteAllText(Path.Combine(LogDir, "xdaemon-2020-01-01.log"), "prefixed");

        DaemonLogger.Prune(LogDir, now);

        Assert.Equal(
            ["daemon-2020-01-01.log.1", "daemon-2020-1-1.log", "daemon-2026-03-14.log", "daemon.log", "notes.txt", "xdaemon-2020-01-01.log"],
            Names()
        );
    }

    [Fact]
    public async Task Write_FileOverFiveMillionBytes_IsCutToZeroBeforeTheWrite()
    {
        var time = At("2026-03-14T09:00:00.000Z");
        var logger = new DaemonLogger(LogDir, time);
        var file = Path.Combine(LogDir, "daemon-2026-03-14.log");
        File.WriteAllBytes(file, new byte[DaemonLogger.MaxBytes + 1]);

        logger.Info("after the cut");
        await logger.FlushAsync();

        Assert.Equal("2026-03-14T09:00:00.000Z [info] after the cut\n", File.ReadAllText(file));
    }

    [Fact]
    public async Task Write_FileOfExactlyFiveMillionBytes_IsKeptAndAppended()
    {
        var time = At("2026-03-14T09:00:00.000Z");
        var logger = new DaemonLogger(LogDir, time);
        var file = Path.Combine(LogDir, "daemon-2026-03-14.log");
        File.WriteAllBytes(file, new byte[DaemonLogger.MaxBytes]);

        logger.Info("appended");
        await logger.FlushAsync();

        var info = new FileInfo(file);
        Assert.Equal(DaemonLogger.MaxBytes + Encoding.UTF8.GetByteCount("2026-03-14T09:00:00.000Z [info] appended\n"), info.Length);
    }

    [Fact]
    public async Task LastError_NoErrorYet_IsNull()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        logger.Info("not an error");
        logger.Warn("not an error either");
        await logger.FlushAsync();

        Assert.Null(logger.LastError);
    }

    [Fact]
    public async Task LastError_AfterErrors_HoldsTheLatestUnredactedText()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));

        logger.Error("first");
        logger.Error("second Bearer abcdef123456");
        logger.Info("later info");
        await logger.FlushAsync();

        Assert.Equal("second Bearer abcdef123456", logger.LastError);
    }

    [Fact]
    public async Task Write_OneThousandLinesFromEightThreads_KeepEachThreadsCallOrderWithNoTornLine()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        const int threads = 8;
        const int perThread = 125;

        await Task.WhenAll(
            Enumerable
                .Range(0, threads)
                .Select(thread => Task.Run(() =>
                {
                    for (var index = 0; index < perThread; index++)
                        logger.Info($"t{thread} n{index:D4}");
                }))
        );
        await logger.FlushAsync();

        var lines = File.ReadAllLines(Path.Combine(LogDir, "daemon-2026-03-14.log"));
        Assert.Equal(threads * perThread, lines.Length);
        for (var thread = 0; thread < threads; thread++)
        {
            var own = lines.Where(line => line.Contains($" t{thread} n", StringComparison.Ordinal)).Select(line => line[(line.LastIndexOf('n') + 1)..]).ToArray();
            Assert.Equal(Enumerable.Range(0, perThread).Select(index => index.ToString("D4", CultureInfo.InvariantCulture)), own);
        }
    }

    [Fact]
    public async Task Write_OneThousandCallsFromOneThread_AreWrittenInCallOrder()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));

        for (var index = 0; index < 1000; index++)
            logger.Info($"line {index:D4}");
        await logger.FlushAsync();

        var lines = File.ReadAllLines(Path.Combine(LogDir, "daemon-2026-03-14.log"));
        Assert.Equal(Enumerable.Range(0, 1000).Select(index => $"2026-03-14T09:00:00.000Z [info] line {index:D4}"), lines);
    }

    [Fact]
    [UnsupportedOSPlatform("windows")]
    public async Task Write_ReadOnlyDirectory_DoesNotThrowIntoTheCaller()
    {
        Assert.SkipWhen(OperatingSystem.IsWindows(), "Unix file modes");
        Assert.SkipWhen(Environment.UserName == "root", "root ignores directory modes");
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        var file = Path.Combine(LogDir, "daemon-2026-03-14.log");
        File.SetUnixFileMode(file, UnixFileMode.UserRead);
        File.SetUnixFileMode(LogDir, UnixFileMode.UserRead | UnixFileMode.UserExecute);

        var failure = Record.Exception(() =>
        {
            logger.Info("cannot be written");
            logger.Error("cannot be written either");
        });
        await logger.FlushAsync();

        Assert.Null(failure);
        Assert.Equal("cannot be written either", logger.LastError);
        File.SetUnixFileMode(LogDir, UnixFileMode.UserRead | UnixFileMode.UserWrite | UnixFileMode.UserExecute);
        File.SetUnixFileMode(file, UnixFileMode.UserRead | UnixFileMode.UserWrite);
    }

    [Fact]
    public async Task Flush_ManyPendingWrites_PutsEveryLineOnDiskWithinTheBudget()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        const int Count = 2000;
        for (var i = 0; i < Count; i++)
            logger.Info($"pending line {i}");

        var started = Stopwatch.GetTimestamp();
        var failure = await Record.ExceptionAsync(() => logger.FlushAsync());
        var elapsed = Stopwatch.GetElapsedTime(started);

        Assert.Null(failure);
        Assert.True(elapsed < DaemonLogger.FlushBudget, $"flush took {elapsed}");
        var lines = File.ReadAllLines(Path.Combine(LogDir, "daemon-2026-03-14.log"));
        Assert.Equal(Count, lines.Count(line => line.Contains("pending line ", StringComparison.Ordinal)));
        Assert.EndsWith($"pending line {Count - 1}", lines[^1], StringComparison.Ordinal);
    }

    private sealed class ManualTime(DateTimeOffset start) : TimeProvider
    {
        private DateTimeOffset _now = start;

        public void Set(string utc) => _now = DateTimeOffset.Parse(utc, CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal);

        public override DateTimeOffset GetUtcNow() => _now;
    }

    [Fact]
    public void Create_ExistingTodayFile_KeepsItsContent()
    {
        var time = At("2026-03-14T09:00:00.000Z");
        Directory.CreateDirectory(LogDir);
        var path = Path.Combine(LogDir, "daemon-2026-03-14.log");
        File.WriteAllText(path, "earlier line\n");

        _ = new DaemonLogger(LogDir, time);

        Assert.Equal("earlier line\n", File.ReadAllText(path));
    }

    [Fact]
    public void Create_OldDatedFilesAndOtherNames_PrunesOnlyTheOldDatedLogs()
    {
        var time = At("2026-03-14T09:00:00.000Z");
        Directory.CreateDirectory(LogDir);
        var old = SeedLog(DateTimeOffset.Parse("2026-03-01T00:00:00Z", CultureInfo.InvariantCulture));
        var kept = SeedLog(DateTimeOffset.Parse("2026-03-08T00:00:00Z", CultureInfo.InvariantCulture));
        File.WriteAllText(Path.Combine(LogDir, "daemon-2020-01-01.log.bak"), "x");
        File.WriteAllText(Path.Combine(LogDir, "daemon-2020-1-1.log"), "x");
        File.WriteAllText(Path.Combine(LogDir, "other.log"), "x");

        _ = new DaemonLogger(LogDir, time);

        var names = Names();
        Assert.DoesNotContain(old, names);
        Assert.Contains(kept, names);
        Assert.Contains("daemon-2020-01-01.log.bak", names);
        Assert.Contains("daemon-2020-1-1.log", names);
        Assert.Contains("other.log", names);
    }

    [Fact]
    public async Task Flush_AfterManyWrites_LeavesEveryLineOnDisk()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));

        for (var i = 0; i < 200; i++)
            logger.Info($"line {i}");
        await logger.FlushAsync();

        var lines = File.ReadAllLines(Path.Combine(LogDir, "daemon-2026-03-14.log"));
        Assert.Equal(200, lines.Length);
        Assert.EndsWith("[info] line 199", lines[^1], StringComparison.Ordinal);
    }

    [Fact]
    public async Task Write_OversizeFileThenManyLines_KeepsOnlyTheLinesWrittenAfterTheCut()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));
        var path = Path.Combine(LogDir, "daemon-2026-03-14.log");
        File.WriteAllBytes(path, new byte[DaemonLogger.MaxBytes + 1]);

        logger.Info("one");
        logger.Info("two");
        await logger.FlushAsync();

        Assert.Equal(
            "2026-03-14T09:00:00.000Z [info] one\n2026-03-14T09:00:00.000Z [info] two\n",
            File.ReadAllText(path)
        );
    }

    [Fact]
    public async Task Error_AfterAnInfo_LastErrorIsNotChangedByOtherLevels()
    {
        var logger = new DaemonLogger(LogDir, At("2026-03-14T09:00:00.000Z"));

        logger.Error("first failure");
        logger.Info("fine");
        logger.Warn("careful");
        await logger.FlushAsync();

        Assert.Equal("first failure", logger.LastError);
    }
}
