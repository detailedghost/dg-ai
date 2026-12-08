using System.Text;
using System.Text.Json;
using Dg.Phone.Crypto;
using Dg.Phone.Nostr;
using Dg.Phone.Receive;
using Dg.Phone.Store;
using Dg.Phone.Vault;

namespace Dg.Phone.Files;

public sealed class ImageReceiverOptions
{
    public required PhoneDb Db { get; init; }

    public required string PhoneRoot { get; init; }

    public required FileRequester Requester { get; init; }

    public required TimeProvider Time { get; init; }

    public required Func<IReadOnlyList<KeyEntry>> Keys { get; init; }

    public required Action OnFinish { get; init; }

    public VaultKeyCache? Vault { get; init; }
}

public sealed class ImageReceiver : IDisposable
{
    public const int MaxPendingImages = 32;
    public const long RetryBaseSeconds = 60;

    private const long RetryMaxSeconds = 60 * 60;
    private const long DaySeconds = 24 * 60 * 60;
    private const string VaultUnavailable = "vault unavailable";

    private static readonly string[] Types = [ImageCodec.Png, ImageCodec.Jpeg, ImageCodec.Webp];

    private readonly Lock _gate = new();
    private readonly ImageReceiverOptions _options;
    private readonly string _dir;
    private readonly CancellationTokenSource _stop = new();
    private readonly Dictionary<string, List<long>> _started = new(StringComparer.Ordinal);
    private Task _running = Task.CompletedTask;
    private bool _active;
    private bool _again;
    private ITimer? _timer;

    public ImageReceiver(ImageReceiverOptions options)
    {
        ArgumentNullException.ThrowIfNull(options);
        _options = options;
        _dir = Path.Join(options.PhoneRoot, PhoneDb.FilesDir);
    }

    public void Wake()
    {
        lock (_gate)
        {
            if (_stop.IsCancellationRequested)
                return;
            if (_active)
            {
                _again = true;
                return;
            }
            _active = true;
            _running = DrainThenRewakeAsync();
        }
    }

    public void Stop()
    {
        _stop.Cancel();
        lock (_gate)
        {
            _timer?.Dispose();
            _timer = null;
        }
    }

    public async Task SettleAsync()
    {
        while (true)
        {
            Task current;
            lock (_gate)
                current = _active ? _running : Task.CompletedTask;
            if (current.IsCompleted)
                return;
            await current;
        }
    }

    public void Dispose()
    {
        Stop();
        _stop.Dispose();
    }

    private long Now() => _options.Time.GetUtcNow().ToUnixTimeSeconds();

    private async Task DrainThenRewakeAsync()
    {
        await Task.Yield();
        try
        {
            await DrainAsync();
        }
        catch (Exception e) when (e is not OutOfMemoryException) { }
        finally
        {
            lock (_gate)
            {
                _active = false;
                if (_again)
                {
                    _again = false;
                    Wake();
                }
            }
        }
    }

    private async Task DrainAsync()
    {
        while (true)
        {
            if (_stop.IsCancellationRequested)
                return;
            var now = Now();
            var rows = _options.Db.ImageFetches();
            ImageFetchRow? due = null;
            foreach (var row in rows)
            {
                if (row.NextAt <= now)
                {
                    due = row;
                    break;
                }
            }
            if (due is null)
            {
                Arm(rows, now);
                return;
            }
            try
            {
                await AttemptAsync(due);
            }
            catch (Exception e) when (e is not OutOfMemoryException)
            {
                        if (_stop.IsCancellationRequested)
                    return;
                Fail(due, "fetch failed");
            }
        }
    }

    private void Arm(List<ImageFetchRow> rows, long now)
    {
        lock (_gate)
        {
            _timer?.Dispose();
            _timer = null;
            if (rows.Count == 0 || _stop.IsCancellationRequested)
                return;
            var wait = TimeSpan.FromSeconds(Math.Max(0, rows[0].NextAt - now));
            _timer = _options.Time.CreateTimer(
                _ =>
                {
                    lock (_gate)
                    {
                        _timer?.Dispose();
                        _timer = null;
                    }
                    Wake();
                },
                null,
                wait,
                Timeout.InfiniteTimeSpan
            );
        }
    }

    private void Finish(ImageFetchRow row, string text, string? fileJson = null)
    {
        _options.Db.FinishImage(row.MessageId, text, fileJson);
        _options.OnFinish();
    }

    private void Fail(ImageFetchRow row, string reason) =>
        Finish(row, ImageText.Unavailable(reason));

    private void Defer(ImageFetchRow row, long now, string reason)
    {
        var attempts = row.Attempts + 1;
        var delay = Math.Min(RetryBaseSeconds * (1L << (int)Math.Min(attempts - 1, 20)), RetryMaxSeconds);
        if (now + delay >= row.Deadline)
        {
            Fail(
                row,
                reason == VaultUnavailable ? reason
                : reason == FetchReason.ToolUnavailable ? "fetch failed"
                : "sender offline"
            );
            return;
        }
        _options.Db.DeferImageFetch(row.MessageId, attempts, now + delay);
    }

    private static bool IsRetryable(string reason) =>
        reason is FetchReason.Timeout
            or FetchReason.NoTransfer
            or FetchReason.RequestNotSent
            or FetchReason.ToolUnavailable;

    private static string Terminal(string reason) =>
        reason == FetchReason.TooLarge ? "too large" : "fetch failed";

    private bool WithinDailyCap(string sender, long now)
    {
        var recent = _started.TryGetValue(sender, out var list)
            ? list.Where(at => at > now - DaySeconds).ToList()
            : [];
        if (recent.Count >= FileRequestHandler.DailyRequestCap)
            return false;
        recent.Add(now);
        _started[sender] = recent;
        return true;
    }

    private static string StoredFileJson(string sha256, string type, long size)
    {
        var builder = new StringBuilder("{\"sha256\":");
        EventId.AppendString(builder, sha256);
        builder.Append(",\"type\":");
        EventId.AppendString(builder, type);
        return builder.Append(",\"size\":").Append(size).Append('}').ToString();
    }

    private string? StoredCopy(string ox)
    {
        if (!_options.Db.HasPlainImage(ox))
            return null;
        foreach (var type in Types)
        {
            var name = ImageCodec.FileName(ox, type);
            if (name is null)
                continue;
            var info = new FileInfo(Path.Join(_dir, name));
            if (info.Exists && info.LinkTarget is null)
                return StoredFileJson(ox, type, info.Length);
        }
        return null;
    }

    private static long StoredSize(long plainBytes, bool sealedItem) =>
        sealedItem ? plainBytes + VaultNames.SealedOverheadBytes : plainBytes;

    private async ValueTask AttemptAsync(ImageFetchRow row)
    {
        var now = Now();
        if (now >= row.Deadline)
        {
            Fail(row, "sender offline");
            return;
        }
        var message = _options.Db.GetMessage(row.MessageId);
        var phi = message?.Phi == 1;
        if (!phi && StoredCopy(row.Ox) is { } copy)
        {
            Finish(row, ImageText.Image, copy);
            return;
        }
        if (row.Attempts == 0 && !WithinDailyCap(row.Sender, now))
        {
            Fail(row, "daily limit");
            return;
        }
        PrivateFile.EnsureDir(_dir);
        if (
            ReceiveStorage.Full(
                _options.PhoneRoot,
                StoredSize(Math.Max(0, row.Size - ImageCodec.GcmTagBytes), phi)
            )
        )
        {
            Fail(row, "storage full");
            return;
        }
        var key = _options.Keys().FirstOrDefault(entry => entry.Id == row.KeyId);
        if (key is null)
        {
            Defer(row, now, FetchReason.RequestNotSent);
            return;
        }
        var result = await _options.Requester.RequestAsync(
            new FileTarget(
                row.X,
                row.Size,
                row.Sender,
                key,
                PhoneStore.ContactRelays(_options.Db, NpubCodec.FromHex(row.Sender))
            ),
            _stop.Token
        );
        if (_stop.IsCancellationRequested)
            return;
        var live = _options.Db.ImageFetches().Find(candidate => candidate.MessageId == row.MessageId);
        if (live is null)
            return;
        if (Now() >= live.Deadline)
        {
            Fail(live, "sender offline");
            return;
        }
        if (!result.Ok)
        {
            if (IsRetryable(result.Reason!))
                Defer(live, Now(), result.Reason!);
            else
                Fail(live, Terminal(result.Reason!));
            return;
        }
        var opened = ImageCodec.Open(
            result.Cipher,
            new ImageOffer(row.X, row.Ox, row.Size, row.Key, row.Nonce)
        );
        if (!opened.Ok)
        {
            Fail(row, opened.Failure!);
            return;
        }
        var name = ImageCodec.FileName(row.Ox, opened.Type!);
        if (name is null)
        {
            Fail(row, "fetch failed");
            return;
        }
        PeriodKey? sealKey = null;
        if (phi && message is not null && _options.Vault is { } vault)
            sealKey = await vault.CurrentAsync();
        if (phi && message is not null && sealKey is null)
        {
            Defer(row, Now(), VaultUnavailable);
            return;
        }
        var plain = opened.Plain!;
        FileLock.WithSync(
            _options.PhoneRoot,
            VaultItems.WriteLockFile,
            "another dg process is writing receive storage; try again",
            () =>
            {
                if (ReceiveStorage.Full(_options.PhoneRoot, StoredSize(plain.Length, phi)))
                {
                    Fail(row, "storage full");
                    return 0;
                }
                if (message is not null && sealKey is not null)
                {
                    SealPhi(row, message, plain, sealKey);
                    return 0;
                }
                PrivateFile.WriteAtomic(Path.Join(_dir, name), plain);
                Finish(row, ImageText.Image, StoredFileJson(row.Ox, opened.Type!, plain.Length));
                return 0;
            }
        );
    }

    private void SealPhi(ImageFetchRow row, MessageRow message, byte[] plain, PeriodKey key)
    {
        var handle =
            PhoneStore.FindContactByNpub(_options.Db, message.Sender)?.Handle
            ?? PhiText.UnknownSenderHandle;
        var sealedItem = VaultItems.SealReceived(
            _options.Db,
            _options.PhoneRoot,
            key,
            message.Sender,
            handle,
            plain,
            message.Ext,
            Now()
        );
        Finish(row, sealedItem.Text);
    }
}
