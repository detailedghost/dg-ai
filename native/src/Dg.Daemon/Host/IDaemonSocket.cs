namespace Dg.Daemon.Host;

public interface IDaemonSocket
{
    ValueTask SendTextAsync(string text, CancellationToken ct);

    ValueTask CloseAsync(int code, string reason, CancellationToken ct);

    ValueTask<string?> ReceiveTextAsync(CancellationToken ct);
}
