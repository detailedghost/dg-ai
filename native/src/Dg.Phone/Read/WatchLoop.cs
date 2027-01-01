using System.Threading.Channels;
using Dg.Phone.Store;
using Microsoft.Data.Sqlite;

namespace Dg.Phone.Read;

internal sealed class WatchLoop(
    ReadSeams seams,
    PhoneDb db,
    string? ext,
    Func<StoredLine> lines,
    Action<string> write,
    bool onlyNew,
    bool untilMessage,
    bool text = false
)
{
    public const double TickMs = 250;
    public const double MinDelayMs = 2_000;
    public const double MaxDelayMs = 8_000;

    private readonly LineFields _fields = text ? new(true, false, false, true) : new(false, false, false);

    private readonly HashSet<string>? _skip = onlyNew ? [.. db.UnreadFor(ext).Select(static row => row.Id)] : null;

    private bool _pruned;

    private long _outputEnd;

    public IReadOnlySet<string>? Skipped => _skip;

    public async ValueTask RunAsync(double seconds, ChannelReader<bool>? frames, CancellationToken ct)
    {
        var boundMs = seconds * 1000;
        _outputEnd = (long)(seams.Time.GetTimestamp() + (seconds + seams.PrintWait.TotalSeconds) * seams.Time.TimestampFrequency);
        var wallDeadline = Now() + Math.Ceiling(seconds) + 1;
        var sleptMs = 0d;
        var version = db.DataVersion();
        var fullGapMs = DelayMs();
        var sinceFullMs = 0d;
        var read = true;
        Task<bool>? frameWait = null;
        for (; ; )
        {
            ct.ThrowIfCancellationRequested();
            var remainingMs = RemainingMs();
            var retry = false;
            var started = seams.Time.GetTimestamp();
            try
            {
                if ((read || remainingMs <= 0) && PrintUnread(TimeSpan.FromMilliseconds(Math.Clamp(remainingMs, 0, TickMs))))
                    return;
            }
            catch (SqliteException e) when (ReadHost.IsBusy(e))
            {
                retry = true;
            }
            if (remainingMs <= 0)
                return;
            sleptMs += seams.Time.GetElapsedTime(started).TotalMilliseconds;
            remainingMs = RemainingMs();
            if (remainingMs <= 0)
                continue;
            var waitMs = Math.Min(TickMs, remainingMs);
            started = seams.Time.GetTimestamp();
            var tick = seams.Sleep(TimeSpan.FromMilliseconds(waitMs), ct);
            while (!tick.IsCompleted)
            {
                if (frames is null)
                {
                    await tick.ConfigureAwait(false);
                    break;
                }
                frameWait ??= frames.WaitToReadAsync(ct).AsTask();
                await Task.WhenAny(tick, frameWait).ConfigureAwait(false);
                if (!frameWait.IsCompleted)
                    continue;
                var open = await frameWait.ConfigureAwait(false);
                frameWait = null;
                if (!open)
                {
                    frames = null;
                    continue;
                }
                while (frames.TryRead(out _)) { }
                try
                {
                    var leftMs = waitMs - seams.Time.GetElapsedTime(started).TotalMilliseconds;
                    if (PrintUnread(TimeSpan.FromMilliseconds(Math.Max(0, leftMs))))
                        return;
                }
                catch (SqliteException e) when (ReadHost.IsBusy(e))
                {
                    retry = true;
                }
            }
            await tick.ConfigureAwait(false);
            sleptMs += Math.Max(waitMs, seams.Time.GetElapsedTime(started).TotalMilliseconds);
            sinceFullMs += waitMs;
            var next = db.DataVersion();
            read = retry || next != version || sinceFullMs >= fullGapMs;
            version = next;
            if (sinceFullMs >= fullGapMs)
            {
                sinceFullMs = 0;
                fullGapMs = DelayMs();
            }
        }

        double RemainingMs() => Math.Min(boundMs - sleptMs, (wallDeadline - Now()) * 1000);
    }

    private void Prune(TimeSpan lockWait)
    {
        if (_pruned)
            return;
        try
        {
            db.PruneMessages(lockWait);
        }
        catch (Exception e) when (e is IOException or UnauthorizedAccessException)
        {
            throw new ReadFailure(e.Message);
        }
        _pruned = true;
    }

    private bool PrintUnread(TimeSpan lockWait)
    {
        var started = seams.Time.GetTimestamp();
        Prune(lockWait);
        var any = false;
        foreach (var row in db.UnreadFor(ext))
        {
            if (_skip is null || !_skip.Contains(row.Id))
            {
                any = true;
                break;
            }
        }
        if (!any)
            return false;
        var line = lines();
        var leftWait = lockWait - seams.Time.GetElapsedTime(started);
        var taken = db.TakeUnreadFor(
            ext,
            _skip,
            row => line.Build(row, _fields) + "\n",
            leftWait > TimeSpan.Zero ? leftWait : TimeSpan.Zero
        );
        var printed = ReadHost.PrintTaken(write, db, ext, taken, seams, _outputEnd);
        if (printed < taken.Count)
            return true;
        return untilMessage && taken.Any(static t => t.Row is { Direction: "in" } row && row.Sender != PhoneDb.SystemSender);
    }

    private double Now() => seams.Time.GetUtcNow().ToUnixTimeSeconds();

    private double DelayMs() => MinDelayMs + Math.Floor(seams.Random() * (MaxDelayMs - MinDelayMs + 1));
}
