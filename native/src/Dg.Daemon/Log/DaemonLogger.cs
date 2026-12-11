using System.Globalization;
using System.Text;
using Dg.Core.Files;
using Dg.Core.Redact;

namespace Dg.Daemon.Log;

public sealed class DaemonLogger
{
    public const int RetentionDays = 7;
    public const int MaxBytes = 5_000_000;
    public static readonly TimeSpan FlushBudget = TimeSpan.FromMilliseconds(2000);

    private const string FilePrefix = "daemon-";
    private const string FileSuffix = ".log";
    private const int StampLength = 10;

    private static readonly UTF8Encoding Utf8 = new(false);

    private readonly string _logDir;
    private readonly TimeProvider _time;
    private readonly Lock _gate = new();
    private readonly Queue<(DateTimeOffset At, byte[] Line)> _queue = new();
    private string _openStamp = "";
    private string _openFile = "";
    private Task _drain = Task.CompletedTask;
    private bool _draining;
    private volatile string? _lastError;

    public DaemonLogger(string logDir, TimeProvider time)
    {
        ArgumentException.ThrowIfNullOrEmpty(logDir);
        ArgumentNullException.ThrowIfNull(time);
        _logDir = logDir;
        _time = time;
        PrivateFile.EnsureDirectory(logDir);
        OpenFileFor(time.GetUtcNow());
    }

    public string? LastError => _lastError;

    public void Info(string message) => Write("info", message);

    public void Warn(string message) => Write("warn", message);

    public void Error(string message)
    {
        _lastError = message;
        Write("error", message);
    }

    public async Task FlushAsync()
    {
        Task pending;
        lock (_gate)
            pending = _drain;
        try
        {
            await pending.WaitAsync(FlushBudget).ConfigureAwait(false);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { }
    }

    public static string FileFor(string logDir, DateTimeOffset at) =>
        Path.Combine(logDir, $"{FilePrefix}{DayStamp(at)}{FileSuffix}");

    public static IReadOnlyList<string> Prune(string logDir, DateTimeOffset now)
    {
        var oldestKept = DayStamp(now.AddDays(-(RetentionDays - 1)));
        var removed = new List<string>();
        foreach (var path in Directory.GetFiles(logDir))
        {
            var name = Path.GetFileName(path);
            if (DatedStamp(name) is { } stamp && string.CompareOrdinal(stamp, oldestKept) < 0)
            {
                File.Delete(path);
                removed.Add(name);
            }
        }
        return removed;
    }

    private static string DayStamp(DateTimeOffset at) =>
        at.UtcDateTime.ToString("yyyy-MM-dd", CultureInfo.InvariantCulture);

    private static string? DatedStamp(string name)
    {
        if (
            name.Length != FilePrefix.Length + StampLength + FileSuffix.Length
            || !name.StartsWith(FilePrefix, StringComparison.Ordinal)
            || !name.EndsWith(FileSuffix, StringComparison.Ordinal)
        )
            return null;
        var stamp = name.AsSpan(FilePrefix.Length, StampLength);
        for (var i = 0; i < stamp.Length; i++)
        {
            var isDash = i is 4 or 7;
            if (isDash ? stamp[i] != '-' : stamp[i] is < '0' or > '9')
                return null;
        }
        return stamp.ToString();
    }

    private string OpenFileFor(DateTimeOffset at)
    {
        var stamp = DayStamp(at);
        if (stamp == _openStamp)
            return _openFile;
        var file = FileFor(_logDir, at);
        if (!File.Exists(file))
            PrivateFile.Create(file, []);
        _openStamp = stamp;
        _openFile = file;
        try
        {
            Prune(_logDir, at);
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
        return file;
    }

    private void Write(string level, string message)
    {
        try
        {
            var redacted = Redaction.Text(message);
            lock (_gate)
            {
                var at = _time.GetUtcNow();
                var line = Utf8.GetBytes(
                    $"{at.UtcDateTime.ToString("yyyy-MM-dd'T'HH:mm:ss.fff'Z'", CultureInfo.InvariantCulture)} [{level}] {redacted}\n"
                );
                _queue.Enqueue((at, line));
                if (_draining)
                    return;
                _draining = true;
                _drain = Task.Run(Drain);
            }
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { }
    }

    private void Drain()
    {
        while (true)
        {
            (DateTimeOffset At, byte[] Line) entry;
            lock (_gate)
            {
                if (!_queue.TryDequeue(out entry))
                {
                    _draining = false;
                    return;
                }
            }
            Append(entry.At, entry.Line);
        }
    }

    private void Append(DateTimeOffset at, byte[] line)
    {
        try
        {
            var file = OpenFileFor(at);
            CutWhenOversize(file);
            using var stream = new FileStream(
                file,
                new FileStreamOptions
                {
                    Mode = FileMode.Append,
                    Access = FileAccess.Write,
                    Share = FileShare.ReadWrite,
                }
            );
            stream.Write(line);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException) { }
    }

    private static void CutWhenOversize(string file)
    {
        try
        {
            var info = new FileInfo(file);
            if (info.Exists && info.Length > MaxBytes)
            {
                using var stream = new FileStream(file, FileMode.Open, FileAccess.Write, FileShare.ReadWrite);
                stream.SetLength(0);
            }
        }
        catch (Exception ex) when (ex is IOException or UnauthorizedAccessException) { }
    }
}
