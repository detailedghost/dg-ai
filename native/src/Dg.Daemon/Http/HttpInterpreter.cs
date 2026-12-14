using System.Net.Sockets;
using Dg.Daemon.Runtime;
using Dg.Daemon.State;

namespace Dg.Daemon.Http;

public sealed class HttpInterpreter(HttpBridge bridge) : IEffectInterpreter
{
    public bool Handles(IDaemonEffect effect) => effect is Respond or ReadBody;

    public IDaemonMessage? Run(IDaemonEffect effect, IMessagePoster poster)
    {
        switch (effect)
        {
            case Respond respond:
                bridge.Complete(respond.RequestId, respond.Response);
                break;
            case ReadBody read:
                _ = ReadAsync(read, poster);
                break;
        }
        return null;
    }

    private async Task ReadAsync(ReadBody read, IMessagePoster poster)
    {
        try
        {
            var body = await bridge.ReadBodyAsync(read.RequestId, read.Cap, read.Headroom, CancellationToken.None).ConfigureAwait(false);
            poster.Post(
                body switch
                {
                    null => new HttpClientAborted(read.RequestId),
                    { TooLarge: true } => HttpBodyRead.Over(read.RequestId),
                    { } bytes => HttpBodyRead.Bytes(read.RequestId, bytes.Bytes),
                }
            );
        }
        catch (Exception ex) when (ex is IOException or SocketException or OperationCanceledException or ObjectDisposedException)
        {
            bridge.Abort(read.RequestId);
        }
        catch (Exception ex) when (ex is not OutOfMemoryException)
        {
            poster.Post(new EffectFailed(read, ex.Message));
        }
    }
}
