using Dg.Phone.Send.Routes;

namespace Dg.Phone.Send;

internal sealed class WrapRouter(IReadOnlyList<IWrapRoute> routes)
{
    public static WrapRouter Create(RelayRoute relay) =>
        new([new LocalKeyRoute(), new DirectRoute(), relay]);

    public async ValueTask<WrapOutcome> SendAsync(
        WrapRequest request,
        CancellationToken cancellationToken
    ) =>
        await TrySendAsync(request, cancellationToken).ConfigureAwait(false)
        ?? throw new InvalidOperationException("no route took the wrap");

    public async ValueTask<WrapOutcome?> TrySendAsync(
        WrapRequest request,
        CancellationToken cancellationToken
    )
    {
        ArgumentNullException.ThrowIfNull(request);
        foreach (var route in routes)
        {
            if (await route.TrySendAsync(request, cancellationToken).ConfigureAwait(false) is { } outcome)
                return outcome;
        }
        return null;
    }
}
