using System.Text;
using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public static class RelayPublisher
{
    public const long DefaultConfirmMs = 10_000;
    public const long DefaultReqMs = 2_000;
    public const long FirstOkGraceMs = 750;

    internal const int ReasonLimit = 200;
    private const string TimeoutReason = "timeout";
    private const string GraceReason = "grace";

    public static async ValueTask<PublishReport> PublishAsync(
        IRelayPool pool,
        IReadOnlyList<string> relays,
        NostrEvent value,
        PublishOptions? options,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(pool);
        ArgumentNullException.ThrowIfNull(relays);
        ArgumentNullException.ThrowIfNull(value);
        ArgumentNullException.ThrowIfNull(time);
        options ??= new PublishOptions();
        var results = new RelayResult[relays.Count];
        var early = false;
        if (options.FirstOkGraceMs is { } grace)
        {
            early = await SettleFirstOkAsync(
                pool,
                relays,
                value,
                options,
                grace,
                results,
                time,
                cancellationToken
            );
        }
        else
        {
            var acks = await pool.PublishAsync(
                relays,
                value,
                TimeSpan.FromMilliseconds(options.ConfirmMs),
                cancellationToken
            );
            for (var i = 0; i < results.Length; i++)
                results[i] = Settle(relays[i], i < acks.Count ? acks[i] : default);
        }
        if (!early && options.ConfirmById && value.Id is { } id)
        {
            var reqMs = options.ReqTimeoutMs ?? Math.Min(DefaultReqMs, options.ConfirmMs);
            await UpgradeUnconfirmedAsync(pool, results, id, reqMs, time, cancellationToken);
        }
        return Report(results);
    }

    private static void CancelQuietly(CancellationTokenSource source)
    {
        try
        {
            source.Cancel();
        }
        catch (ObjectDisposedException) { }
    }

    private static async Task<bool> SettleFirstOkAsync(
        IRelayPool pool,
        IReadOnlyList<string> relays,
        NostrEvent value,
        PublishOptions options,
        long graceMs,
        RelayResult[] results,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        var confirm = TimeSpan.FromMilliseconds(options.ConfirmMs);
        var firstOk = new TaskCompletionSource(TaskCreationOptions.RunContinuationsAsynchronously);
        var settled = new RelayResult?[relays.Count];
        var gate = new Lock();
        var closed = false;
        HashSet<string> seen = new(StringComparer.Ordinal);
        var tasks = new Task[relays.Count];
        var work = CancellationTokenSource.CreateLinkedTokenSource(options.Lifetime);
        var workToken = work.Token;
        var callerLink = cancellationToken.Register(static state => CancelQuietly((CancellationTokenSource)state!), work);
        for (var i = 0; i < tasks.Length; i++)
        {
            var index = i;
            var relay = relays[i];
            var duplicate = RelayUrl.Normalize(relay) is { } key && !seen.Add(key);
            tasks[i] = Task.Run(
                async () =>
                {
                    RelayResult result;
                    try
                    {
                        result = await SettleOneAsync(
                            pool,
                            relay,
                            duplicate,
                            value,
                            confirm,
                            workToken
                        );
                    }
                    catch (OperationCanceledException) when (workToken.IsCancellationRequested)
                    {
                        return;
                    }
                    lock (gate)
                    {
                        if (!closed)
                            settled[index] = result;
                    }
                    if (Counts(options, result))
                        firstOk.TrySetResult();
                },
                CancellationToken.None
            );
        }
        using var stop = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        var grace = GraceAsync(firstOk.Task, graceMs, time, stop.Token);
        var all = Task.WhenAll(tasks);
        _ = all.ContinueWith(
            static (task, state) =>
            {
                _ = task.Exception;
                ((CancellationTokenSource)state!).Dispose();
            },
            work,
            TaskScheduler.Default
        );
        await Task.WhenAny(all, grace);
        await stop.CancelAsync();
        cancellationToken.ThrowIfCancellationRequested();
        await callerLink.DisposeAsync();
        if (all.IsFaulted)
            await all;
        lock (gate)
        {
            closed = true;
            for (var i = 0; i < results.Length; i++)
            {
                results[i] =
                    settled[i] ?? new RelayResult(relays[i], RelayStatus.Unconfirmed, GraceReason);
            }
        }
        foreach (var result in results)
        {
            if (Counts(options, result))
                return true;
        }
        return false;
    }

    private static async Task GraceAsync(
        Task firstOk,
        long graceMs,
        TimeProvider time,
        CancellationToken stop
    )
    {
        try
        {
            await firstOk.WaitAsync(stop);
            await Task.Delay(TimeSpan.FromMilliseconds(graceMs), time, stop);
        }
        catch (OperationCanceledException) { }
    }

    private static bool Counts(PublishOptions options, RelayResult result) =>
        result.Status == RelayStatus.Ok
        && (options.FirstOkFrom is null || RelayLists.Contains(options.FirstOkFrom, result.Relay));

    private static async Task<RelayResult> SettleOneAsync(
        IRelayPool pool,
        string relay,
        bool duplicate,
        NostrEvent value,
        TimeSpan confirm,
        CancellationToken cancellationToken
    )
    {
        if (duplicate)
            return Settle(relay, new PublishAck(false, "duplicate url"));
        var acks = await pool.PublishAsync([relay], value, confirm, cancellationToken);
        return Settle(relay, acks.Count > 0 ? acks[0] : default);
    }

    private static RelayResult Settle(string relay, PublishAck ack)
    {
        if (ack.Accepted)
            return new RelayResult(relay, RelayStatus.Ok);
        var reason = CleanReason(ack.Reason);
        return IsTimeout(reason)
            ? new RelayResult(relay, RelayStatus.Unconfirmed, TimeoutReason)
            : new RelayResult(relay, RelayStatus.Rejected, reason);
    }

    private static string CleanReason(string? raw)
    {
        raw ??= "";
        var builder = new StringBuilder(raw.Length);
        var inRun = false;
        foreach (var c in raw)
        {
            if (c < ' ')
            {
                if (!inRun)
                    builder.Append(' ');
                inRun = true;
                continue;
            }
            inRun = false;
            builder.Append(c);
        }
        var flat = builder.ToString().Trim();
        if (flat.Length == 0)
            return "rejected";
        return flat.Length > ReasonLimit ? flat[..ReasonLimit] : flat;
    }

    private static bool IsTimeout(string reason) =>
        reason.Equals("publish timed out", StringComparison.OrdinalIgnoreCase)
        || reason.Equals(TimeoutReason, StringComparison.OrdinalIgnoreCase);

    private static async Task UpgradeUnconfirmedAsync(
        IRelayPool pool,
        RelayResult[] results,
        string id,
        long reqMs,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        List<Task> checks = [];
        for (var i = 0; i < results.Length; i++)
        {
            if (results[i].Status != RelayStatus.Unconfirmed)
                continue;
            var index = i;
            var relay = results[i].Relay;
            checks.Add(
                Task.Run(
                    async () =>
                    {
                        if (await HasEventAsync(pool, relay, id, reqMs, time, cancellationToken))
                            results[index] = new RelayResult(relay, RelayStatus.Ok);
                    },
                    cancellationToken
                )
            );
        }
        await Task.WhenAll(checks);
    }

    private static async Task<bool> HasEventAsync(
        IRelayPool pool,
        string relay,
        string id,
        long reqMs,
        TimeProvider time,
        CancellationToken cancellationToken
    )
    {
        var wait = TimeSpan.FromMilliseconds(reqMs);
        using var query = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken);
        try
        {
            var events = await pool.QueryAsync(
                    [relay],
                    new RelayFilter { Ids = [id] },
                    wait,
                    query.Token
                )
                .AsTask()
                .WaitAsync(wait, time, query.Token);
            foreach (var found in events)
            {
                if (found.Id == id)
                    return true;
            }
            return false;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            throw;
        }
        catch (Exception)
        {
            return false;
        }
        finally
        {
            await query.CancelAsync();
        }
    }

    private static PublishReport Report(RelayResult[] results)
    {
        List<string> ok = [];
        List<string> unconfirmed = [];
        List<RelayFailure> failed = [];
        foreach (var result in results)
        {
            switch (result.Status)
            {
                case RelayStatus.Ok:
                    ok.Add(result.Relay);
                    break;
                case RelayStatus.Unconfirmed:
                    unconfirmed.Add(result.Relay);
                    break;
                default:
                    failed.Add(new RelayFailure(result.Relay, result.Reason));
                    break;
            }
        }
        return new PublishReport(ok, unconfirmed, failed, results);
    }
}
