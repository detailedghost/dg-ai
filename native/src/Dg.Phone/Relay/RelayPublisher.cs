using System.Text;
using Dg.Phone.Nostr;

namespace Dg.Phone.Relay;

public static class RelayPublisher
{
    public const long DefaultConfirmMs = 10_000;
    public const long DefaultReqMs = 2_000;

    internal const int ReasonLimit = 200;
    private const string TimeoutReason = "timeout";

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
        var acks = await pool.PublishAsync(
            relays,
            value,
            TimeSpan.FromMilliseconds(options.ConfirmMs),
            cancellationToken
        );
        var results = new RelayResult[relays.Count];
        for (var i = 0; i < results.Length; i++)
            results[i] = Settle(relays[i], i < acks.Count ? acks[i] : default);
        if (options.ConfirmById && value.Id is { } id)
        {
            var reqMs = options.ReqTimeoutMs ?? Math.Min(DefaultReqMs, options.ConfirmMs);
            await UpgradeUnconfirmedAsync(pool, results, id, reqMs, time, cancellationToken);
        }
        return Report(results);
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

    private static string CleanReason(string raw)
    {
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
