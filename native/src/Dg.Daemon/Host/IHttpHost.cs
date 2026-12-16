namespace Dg.Daemon.Host;

public interface IHttpHost : IAsyncDisposable
{
    void Bind(int port);

    Task ServeAsync(IDaemonHandler handler, CancellationToken ct);
}
