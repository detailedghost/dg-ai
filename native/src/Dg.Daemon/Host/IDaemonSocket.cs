namespace Dg.Daemon.Host;

public interface IDaemonSocket
{
    ValueTask SendTextAsync(string text, CancellationToken ct);

    ValueTask SendBytesAsync(ReadOnlyMemory<byte> utf8, CancellationToken ct);

    ValueTask CloseAsync(int code, string reason, CancellationToken ct);

    ValueTask<byte[]?> ReceiveAsync(CancellationToken ct);

    int LastMessageBytes => -1;
}
