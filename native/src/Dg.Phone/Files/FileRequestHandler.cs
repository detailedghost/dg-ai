using System.Text.RegularExpressions;
using Dg.Phone.Receive;
using Dg.Phone.Store;

namespace Dg.Phone.Files;

public sealed partial class FileRequestHandler : IDisposable
{
    public const long SkewSeconds = 5 * 60;
    public const int SeenLimit = 256;
    public const int DailyRequestCap = 20;

    private const long SeenSeconds = 60 * 60;
    private const int SendQueueDepth = 4;
    private const long DaySeconds = 24 * 60 * 60;

    private readonly Lock _gate = new();
    private readonly PhoneDb _db;
    private readonly string _phoneRoot;
    private readonly WormholeClient _wormhole;
    private readonly TimeProvider _time;
    private readonly ReplayGuard _seen = new(SeenSeconds, SeenLimit);
    private readonly HashSet<string> _open = new(StringComparer.Ordinal);
    private readonly Dictionary<string, List<long>> _started = new(StringComparer.Ordinal);
    private readonly Queue<SendJob> _queue = new();
    private readonly CancellationTokenSource _stop = new();
    private Task _running = Task.CompletedTask;
    private bool _active;

    public FileRequestHandler(
        PhoneDb db,
        string phoneRoot,
        WormholeClient wormhole,
        TimeProvider time
    )
    {
        ArgumentNullException.ThrowIfNull(db);
        ArgumentNullException.ThrowIfNull(wormhole);
        ArgumentNullException.ThrowIfNull(time);
        _db = db;
        _phoneRoot = phoneRoot;
        _wormhole = wormhole;
        _time = time;
    }

    [GeneratedRegex(@"^[0-9a-f]{64}\z")]
    private static partial Regex XPattern();

    public void Handle(ControlRumor request)
    {
        ArgumentNullException.ThrowIfNull(request);
        lock (_gate)
        {
            if (_stop.IsCancellationRequested || Accept(request) is not { } job)
                return;
            _queue.Enqueue(job);
            Pump();
        }
    }

    public void Stop()
    {
        lock (_gate)
            _queue.Clear();
        _stop.Cancel();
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

    private SendJob? Accept(ControlRumor request)
    {
        var now = _time.GetUtcNow().ToUnixTimeSeconds();
        var x = RumorBody.TagValue(request.Tags, "x");
        var code = RumorBody.TagValue(request.Tags, "code");
        if (x is null || !XPattern().IsMatch(x) || code is null || !WormholePins.CodePattern().IsMatch(code))
            return null;
        if (Math.Abs(now - request.CreatedAt) > SkewSeconds)
            return null;
        if (PhoneStore.FindContactByNpub(_db, NpubCodec.FromHex(request.From)) is null)
            return null;
        var idKey = $"id:{request.Id}";
        var codeKey = $"code:{code}";
        if (_seen.Has(idKey, now) || _seen.Has(codeKey, now))
            return null;
        if (
            _db.OutboxKeyId(x) != request.KeyId
            || !_db.OutboxRecipients(x).Contains(request.From, StringComparer.Ordinal)
        )
            return null;
        var file = Path.Join(_phoneRoot, PhoneDb.OutboxDir, x);
        var info = new FileInfo(file);
        if (!info.Exists || info.LinkTarget is not null)
            return null;
        var slot = $"{request.From}:{x}";
        if (_open.Contains(slot) || _queue.Count >= SendQueueDepth)
            return null;
        var recent = _started.TryGetValue(request.From, out var list)
            ? list.Where(at => at > now - DaySeconds).ToList()
            : [];
        if (recent.Count >= DailyRequestCap)
            return null;
        recent.Add(now);
        _started[request.From] = recent;
        _seen.Add(idKey, now);
        _seen.Add(codeKey, now);
        _open.Add(slot);
        return new SendJob(slot, code, file);
    }

    private void Pump()
    {
        if (_active || _stop.IsCancellationRequested || !_queue.TryDequeue(out var job))
            return;
        _active = true;
        _running = RunAsync(job);
    }

    private async Task RunAsync(SendJob job)
    {
        await Task.Yield();
        try
        {
            await _wormhole.SendAsync(job.Code, job.File, _stop.Token);
        }
        catch (Exception e) when (e is not OutOfMemoryException) { }
        finally
        {
            lock (_gate)
            {
                _open.Remove(job.Slot);
                _active = false;
                Pump();
            }
        }
    }

    private readonly record struct SendJob(string Slot, string Code, string File);
}
