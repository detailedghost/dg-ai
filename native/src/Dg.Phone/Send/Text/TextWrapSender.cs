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
            var ambiguous = false;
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
                ambiguous = reply is null ? client.RequestWritten : reply is { Ok: false, Error: LocalProtocol.PublishFailed };
                if (reply is null)
                {
                    _down |= client.RequestWritten;
                    await client.DisposeAsync().ConfigureAwait(false);
                }
                else
                    _idle.Push(client);
            }
            if (reply is { Ok: true, Via: { } via, Results: { } results })
                return new WrapOutcome(via, Report(results));
            if (ambiguous)
                return NotConfirmed(request);
        }
        return await router.SendAsync(request, cancellationToken).ConfigureAwait(false);
    }

    public async ValueTask DisposeAsync()
    {
        _stalled.Dispose();
        while (_idle.TryPop(out var client))
            await client.DisposeAsync().ConfigureAwait(false);
    }

    private async ValueTask<LocalClient?> AcquireAsync(CancellationToken cancellationToken)
    {
        if (_idle.TryPop(out var idle))
            return idle;
        if (_down)
            return null;
        var opened = await connect(cancellationToken).ConfigureAwait(false);
        if (opened is null)
            _down = true;
        return opened;
    }

    private static WrapOutcome NotConfirmed(WrapRequest request)
    {
        IReadOnlyList<string> relays = request.CardRelays.Count > 0 ? request.CardRelays : ["listener"];
        return new WrapOutcome(
            RouteVia.Relay,
            new PublishReport([], [.. relays], [], [.. relays.Select(static r => new RelayResult(r, RelayStatus.Unconfirmed, "not confirmed"))])
        );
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
                case "ok":
                    ok.Add(outcome.Relay);
                    results.Add(new RelayResult(outcome.Relay, RelayStatus.Ok));
                    break;
                case "unconfirmed":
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
