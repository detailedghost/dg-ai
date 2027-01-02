using System.Net;
using System.Net.NetworkInformation;
using System.Net.Sockets;

namespace Dg.Tests.Shared;

internal static class TestPorts
{
    internal const int First = 15000;
    internal const int BlockSize = 1000;
    internal const int Blocks = 17;

    private static readonly TcpListener s_claim = ClaimBlock();
    private static int s_next = -1;

    internal static int BlockStart => ((IPEndPoint)s_claim.LocalEndpoint).Port;

    /// <summary>Returns a port with no listener from this process's block, and opens no socket on it.</summary>
    public static int Free()
    {
        for (var attempt = 1; attempt < BlockSize; attempt++)
        {
            var port = BlockStart + 1 + (int)((uint)Interlocked.Increment(ref s_next) % (BlockSize - 1));
            if (!HasListener(port))
                return port;
        }
        throw new InvalidOperationException("no free loopback port for a test");
    }

    internal static TcpListener ClaimBlock()
    {
        for (var block = 0; block < Blocks; block++)
        {
            if (TryListen(First + block * BlockSize) is { } claim)
                return claim;
        }
        throw new InvalidOperationException("other processes hold every block of test ports");
    }

    private static bool HasListener(int port) =>
        Array.Exists(IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpListeners(), endpoint => endpoint.Port == port);

    private static TcpListener? TryListen(int port)
    {
        var listener = new TcpListener(IPAddress.Loopback, port) { ExclusiveAddressUse = true };
        try
        {
            listener.Start();
            return listener;
        }
        catch (SocketException)
        {
            listener.Dispose();
            return null;
        }
    }
}
