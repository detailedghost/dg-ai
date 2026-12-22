using Dg.Phone.Receive;
using Dg.Phone.Relay;
using Dg.Phone.Store;

namespace Dg.Phone.Send.Routes;

internal sealed class RelayRoute(
    IRelayPool pool,
    PhoneDb db,
    Func<IReadOnlyList<string>> ownRelays,
    TimeProvider time,
    CancellationToken lifetime = default
) : IWrapRoute
{
    public async ValueTask<WrapOutcome?> TrySendAsync(
        WrapRequest request,
        CancellationToken cancellationToken
    )
    {
        var outgoing = await SendRelays
            .OutgoingAsync(
                pool,
                db,
                request.CardRelays,
                ownRelays(),
                PhoneStore.PubkeyHex(request.To),
                SendRelays.InboxLookup,
                time,
                cancellationToken
            )
            .ConfigureAwait(false);
        if (request.Fits is { } fits && !fits(outgoing.Relays))
            return null;
        var confirm =
            request.ConfirmMs
            ?? PublishConfirm.Resolve(
                Environment.GetEnvironmentVariable(PublishConfirm.EnvName),
                PhoneStore.ReadPublishConfirm(db)
            );
        var options = request.FirstOk
            ? new PublishOptions
            {
                ConfirmMs = confirm,
                FirstOkGraceMs = RelayPublisher.FirstOkGraceMs,
                FirstOkFrom = outgoing.Recipient,
                Lifetime = lifetime,
            }
            : new PublishOptions { ConfirmMs = confirm };
        var report = await RelayPublisher
            .PublishAsync(pool, outgoing.Relays, request.Event, options, time, cancellationToken)
            .ConfigureAwait(false);
        return new WrapOutcome(RouteVia.Relay, report);
    }
}
