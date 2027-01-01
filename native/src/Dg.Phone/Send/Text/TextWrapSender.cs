using System.Collections.Concurrent;
using Dg.Phone.Local;
using Dg.Phone.Relay;

namespace Dg.Phone.Send.Text;

internal sealed class TextWrapSender(
    LocalClient? first,
    Func<CancellationToken, ValueTask<LocalClient?>> connect,
    WrapRouter router,
    TimeSpan limit,
    long confirmMs
) : IAsyncDisposable
{
    private readonly ConcurrentStack<LocalClient> _idle = first is null ? [] : new([first]);
    private readonly CancellationTokenSource _stalled = new();
    private volatile bool _down = first is null;

    public async ValueTask<WrapOutcome> SendAsync(WrapRequest request, CancellationToken cancellationToken)
    {
        if (await AcquireAsync(cancellationToken).ConfigureAwait(false) is { } client)
        {
            LocalReply? reply = null;
            using var bounded = CancellationTokenSource.CreateLinkedTokenSource(cancellationToken, _stalled.Token);
            try
            {
                bounded.CancelAfter(limit);
                reply = await client
                    .PublishAsync(
                        request.Event,
                        request.To,
                        request.CardRelays,
                        request.FirstOk ? LocalProtocol.FirstOk : LocalProtocol.Full,
                        confirmMs,
                        bounded.Token
                    )
                    .ConfigureAwait(false);
            }
            catch (Exception e)
                when (e is OperationCanceledException or IOException or ObjectDisposedException
                    && !cancellationToken.IsCancellationRequested
                    && bounded.IsCancellationRequested
                )
            {
                _down = true;
                await _stalled.CancelAsync().ConfigureAwait(false);
            }
            finally
            {
                if (reply is null)
                {
                    _down = true;
                    await client.DisposeAsync().ConfigureAwait(false);
                }
                else
                    _idle.Push(client);
            }
            if (reply is { Ok: true, Via: { } via, Results: { } results })
                return new WrapOutcome(via, Report(results));
            if (reply is not { Ok: false })
                return await ResendAsync(request, cancellationToken).ConfigureAwait(false);
        }
        return await router.SendAsync(request, cancellationToken).ConfigureAwait(false);
    }

    private async ValueTask<WrapOutcome> ResendAsync(WrapRequest request, CancellationToken cancellationToken)
    {
        WrapOutcome outcome;
        try
        {
            outcome = await router.SendAsync(request, cancellationToken).ConfigureAwait(false);
        }
        catch (Exception e) when (e is not OperationCanceledException || !cancellationToken.IsCancellationRequested)
        {
            return Unknown(RouteVia.Relay, request.CardRelays, []);
        }
        var report = outcome.Report;
        return report.Ok.Count > 0 || report.Unconfirmed.Count > 0
            ? outcome
            : Unknown(outcome.Via, request.CardRelays, [.. report.Failed.Select(static f => f.Relay)]);
    }

    private static WrapOutcome Unknown(string via, IReadOnlyList<string> card, IReadOnlyList<string> tried)
    {
        IReadOnlyList<string> relays = tried.Count > 0 ? tried : card.Count > 0 ? card : ["listener"];
        return new(
            via,
            new PublishReport(
                [],
                relays,
                [],
                [.. relays.Select(static relay => new RelayResult(relay, RelayStatus.Unconfirmed, "the listener did not answer"))]
            )
        );
    }

    public async ValueTask DisposeAsync()
    {
        _stalled.Dispose();
        while (_idle.TryPop(out var client))
            await client.DisposeAsync().ConfigureAwait(false);
    }

    private async ValueTask<LocalClient?> AcquireAsync(CancellationToken cancellationToken)
    {
        if (_down)
            return null;
        if (_idle.TryPop(out var idle))
            return idle;
        var opened = await connect(cancellationToken).ConfigureAwait(false);
        if (opened is null)
            _down = true;
        return opened;
    }

    private static PublishReport Report(List<RelayOutcome> outcomes)
    {
        List<string> ok = [];
        List<string> unconfirmed = [];
        List<RelayFailure> failed = [];
        List<RelayResult> results = new(outcomes.Count);
        foreach (var outcome in outcomes)
        {
            var reason = outcome.Reason ?? "";
            switch (outcome.Status)
            {
                case RelayOutcome.Ok:
                    ok.Add(outcome.Relay);
                    results.Add(new RelayResult(outcome.Relay, RelayStatus.Ok));
                    break;
                case RelayOutcome.Unconfirmed:
                    unconfirmed.Add(outcome.Relay);
                    results.Add(new RelayResult(outcome.Relay, RelayStatus.Unconfirmed, reason));
                    break;
                default:
                    failed.Add(new RelayFailure(outcome.Relay, reason));
                    results.Add(new RelayResult(outcome.Relay, RelayStatus.Rejected, reason));
                    break;
            }
        }
        return new PublishReport(ok, unconfirmed, failed, results);
    }
}
