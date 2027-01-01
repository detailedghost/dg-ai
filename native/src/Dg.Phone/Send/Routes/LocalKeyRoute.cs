namespace Dg.Phone.Send.Routes;

internal sealed class LocalKeyRoute : IWrapRoute
{
    public ValueTask<WrapOutcome?> TrySendAsync(WrapRequest request, CancellationToken cancellationToken) =>
        ValueTask.FromResult<WrapOutcome?>(null);
}
