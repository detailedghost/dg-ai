using Dg.Core.Plugins.Contract;
using Dg.Phone.Store;

namespace Dg.Phone.Local;

internal static class SubscribeHandler
{
    public static LocalReply Ack() => new() { Op = LocalProtocol.SubscribeOp, Ok = true };

    public static byte[] Row(MessageInserted row) =>
        LocalJson.Write(
            new LocalReply
            {
                Op = LocalProtocol.RowOp,
                Ok = true,
                Id = row.Id,
                Ext = row.Ext,
                PeerExt = row.PeerExt,
            }
        );

    public static async Task PumpAsync(
        SubscribeHub.Subscriber subscriber,
        LocalConnection connection,
        uint requestId,
        CancellationToken ct
    )
    {
        await foreach (var row in subscriber.Rows.ReadAllAsync(ct).ConfigureAwait(false))
            await connection.WriteAsync(FrameFlags.Event, requestId, Row(row), ct).ConfigureAwait(false);
    }
}
