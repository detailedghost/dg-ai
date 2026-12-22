namespace Dg.Phone.Send.Routes;

internal sealed class DirectRoute : IWrapRoute
{
    public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken) =>
        ValueTask.FromResult<WrapOutcome?>(null);
}
