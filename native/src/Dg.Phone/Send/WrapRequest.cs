using Dg.Phone.Nostr;
using Dg.Phone.Relay;

namespace Dg.Phone.Send;

internal static class RouteVia
{
    public const string Relay = "relay";
}

internal sealed record WrapRequest(
    NostrEvent Event,
    string To,
    IReadOnlyList<string> CardRelays,
    bool FirstOk,
    long? ConfirmMs = null,
    Func<IReadOnlyList<string>, bool>? Fits = null
);

internal sealed record WrapOutcome(string Via, PublishReport Report);

internal interface IWrapRoute
{
    ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken);
}
