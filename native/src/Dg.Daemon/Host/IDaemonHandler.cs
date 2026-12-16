namespace Dg.Daemon.Host;

public interface IDaemonHandler
{
    ValueTask<DaemonResponse> HandleAsync(DaemonRequest request, CancellationToken ct);

    ValueTask OnSocketAsync(DaemonRequest request, IDaemonSocket socket, CancellationToken ct);
}
