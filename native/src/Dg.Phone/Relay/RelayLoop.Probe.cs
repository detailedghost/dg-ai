using System.Runtime.CompilerServices;
using Dg.Phone.Nostr;
using Dg.Phone.Store;

namespace Dg.Phone.Relay;

public sealed partial class RelayLoop
{
    public async ValueTask<ProbeOutcome> ProbeAsync(CancellationToken cancellationToken)
    {
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken,
            _stop.Token
        );
        var outcome = ProbeOutcome.Skipped;
        await RunExclusiveAsync(async token => outcome = await ProbeCoreAsync(token), linked.Token);
        return outcome;
    }

    public async IAsyncEnumerable<ProbeOutcome> LivenessAsync(
        [EnumeratorCancellation] CancellationToken cancellationToken = default
    )
    {
        var liveness = _options.Liveness;
        using var linked = CancellationTokenSource.CreateLinkedTokenSource(
            cancellationToken,
            _stop.Token
        );
        while (!linked.IsCancellationRequested)
        {
            var gap = TimeSpan.FromMilliseconds(
                Liveness.DelayMs(liveness.Random(), liveness.MinMs, liveness.MaxMs)
            );
            var canceled = false;
            try
            {
                await Task.Delay(gap, _options.Time, linked.Token);
            }
            catch (OperationCanceledException)
            {
                canceled = true;
            }
            if (canceled)
                yield break;
            yield return await ProbeAsync(linked.Token);
        }
    }

    private async ValueTask<ProbeOutcome> ProbeCoreAsync(CancellationToken cancellationToken)
    {
        try
        {
            if (!TryPickProbe(out var key, out var relay))
            {
                Report("probe-failed");
                return ProbeOutcome.Failed;
            }
            var probe = _wrapper.WrapProbe(key.Secret, key.Pub);
            var liveness = _options.Liveness;
            var report = await RelayPublisher.PublishAsync(
                _options.Pool,
                [relay],
                probe,
                new PublishOptions { ConfirmMs = liveness.ConfirmMs, ConfirmById = false },
                _options.Time,
                cancellationToken
            );
            var saw = await Liveness.WaitForIdAsync(
                HasDelivered,
                probe.Id!,
                liveness.WaitMs,
                _options.Time,
                cancellationToken
            );
            if (IsStopped)
                return ProbeOutcome.Skipped;
            var owed = report.Ok.Count > 0 || report.Unconfirmed.Count > 0;
            if (owed && !saw)
                return await ResubscribeAsync(cancellationToken);
            Report(owed ? "heartbeat" : "probe-failed");
            return owed ? ProbeOutcome.Heartbeat : ProbeOutcome.Failed;
        }
        catch (OperationCanceledException) when (cancellationToken.IsCancellationRequested)
        {
            return ProbeOutcome.Skipped;
        }
        catch (Exception)
        {
            if (IsStopped)
                return ProbeOutcome.Skipped;
            Report("probe-failed");
            return ProbeOutcome.Failed;
        }
    }

    private async ValueTask<ProbeOutcome> ResubscribeAsync(CancellationToken cancellationToken)
    {
        Report("resubscribe");
        lock (_gate)
            _sub?.Close();
        _options.Pool.Close(_relays);
        FetchStart begin;
        IReadOnlyList<string> relays;
        lock (_gate)
        {
            if (_stopped)
                return ProbeOutcome.Skipped;
            begin = BeginFetch();
            relays = _relays;
            try
            {
                OpenSubscription();
            }
            catch
            {
                _fetchesInFlight--;
                throw;
            }
        }
        await FinishFetchAsync(begin, relays, cancellationToken);
        ReopenSubscription();
        return IsStopped ? ProbeOutcome.Skipped : ProbeOutcome.Resubscribed;
    }

    private bool TryPickProbe(out KeyEntry key, out string relay)
    {
        lock (_gate)
        {
            key = null!;
            relay = "";
            if (_relays.Count == 0)
                return false;
            var numberKeyId = PhoneStore.NumberKeyId(_options.Db);
            var picked = FindKey(numberKeyId) ?? (_keys.Count > 0 ? _keys[0] : null);
            if (picked is null)
                return false;
            key = picked;
            relay = _relays[_probeCursor % _relays.Count];
            _probeCursor++;
            return true;
        }
    }

    private KeyEntry? FindKey(string? id)
    {
        foreach (var key in _keys)
        {
            if (key.Id == id)
                return key;
        }
        return null;
    }

    private bool HasDelivered(string id)
    {
        lock (_gate)
            return _delivered.Contains(id);
    }

    private bool IsStopped
    {
        get
        {
            lock (_gate)
                return _stopped;
        }
    }

    private void Report(string kind) => _log($"phone: listener {kind}");
}
