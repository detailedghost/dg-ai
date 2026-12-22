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
    bool untilMessage
)
{
    public const double TickMs = 250;
    public const double MinDelayMs = 2_000;
    public const double MaxDelayMs = 8_000;

    private static readonly LineFields Fields = new(false, false, false);

    private readonly HashSet<string>? _skip = onlyNew ? [.. db.UnreadFor(ext).Select(static row => row.Id)] : null;

    public async ValueTask RunAsync(double seconds, ChannelReader<bool>? frames, CancellationToken ct)
    {
        var boundMs = seconds * 1000;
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
            var remainingMs = Math.Min(boundMs - sleptMs, (wallDeadline - Now()) * 1000);
            var retry = false;
            try
            {
                if ((read || remainingMs <= 0) && PrintUnread())
                    return;
            }
            catch (SqliteException e) when (ReadHost.IsBusy(e))
            {
                retry = true;
            }
            if (remainingMs <= 0)
                return;
            var waitMs = Math.Min(TickMs, remainingMs);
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
                    if (PrintUnread())
                        return;
                }
                catch (SqliteException e) when (ReadHost.IsBusy(e))
                {
                    retry = true;
                }
            }
            await tick.ConfigureAwait(false);
            sleptMs += waitMs;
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
    }

    private bool PrintUnread()
    {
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
        var taken = db.TakeUnreadFor(ext, _skip, row => line.Build(row, Fields) + "\n");
        var done = 0;
        try
        {
            for (; done < taken.Count; done++)
                write(taken[done].Text);
        }
        catch (IOException)
        {
            db.ReleaseUnread(ext, taken.Skip(done));
            throw ReadHost.Closed();
        }
        return untilMessage && taken.Any(static t => t.Row is { Direction: "in" } row && row.Sender != PhoneDb.SystemSender);
    }

    private double Now() => seams.Time.GetUtcNow().ToUnixTimeSeconds();

    private double DelayMs() => MinDelayMs + Math.Floor(seams.Random() * (MaxDelayMs - MinDelayMs + 1));
}
