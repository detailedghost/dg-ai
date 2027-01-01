using Dg.Phone.Relay;

namespace Dg.Phone.Send;

internal static class SendPool
{
    public static RelayPool Create(TimeProvider time) => new(time);
}
