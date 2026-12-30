using System.Net;
using System.Net.Sockets;

namespace Dg.Tests.Shared;

internal static class TestPorts
{
    internal const int First = 15000;
    internal const int Count = 17000;

    private static int s_next = Random.Shared.Next(Count);

    /// <summary>Returns a free loopback port below the range the OS gives to other sockets.</summary>
    public static int Free()
    {
        for (var attempt = 0; attempt < Count; attempt++)
        {
            var port = First + (int)((uint)Interlocked.Increment(ref s_next) % Count);
            try
            {
                using var probe = new TcpListener(IPAddress.Loopback, port);
                probe.Start();
                return port;
            }
            catch (SocketException) { }
        }
        throw new InvalidOperationException("no free loopback port for a test");
    }
}
