using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;

namespace Dg.Core.Tests.Shared;

[CollectionDefinition(nameof(TestPortsProbeTests), DisableParallelization = true)]
[Collection(nameof(TestPortsProbeTests))]
public sealed class TestPortsProbeTests
{
    [Fact]
    public void Free_NextPortIsBoundWithoutAListener_ReturnsItBecauseTheProbeNeverBinds()
    {
        var next = After(TestPorts.Free());
        using var holder = BoundWithoutAddressReuse(next);

        Assert.Equal(next, TestPorts.Free());
    }

    [Fact]
    public void Free_NextPortHasAListener_SkipsIt()
    {
        var next = After(TestPorts.Free());
        using var holder = new TcpListener(IPAddress.Loopback, next);
        holder.Start();

        Assert.NotEqual(next, TestPorts.Free());
    }

    private static int After(int port) => port + 1 < TestPorts.BlockStart + TestPorts.BlockSize ? port + 1 : TestPorts.BlockStart + 1;

    private static Socket BoundWithoutAddressReuse(int port)
    {
        var socket = new Socket(AddressFamily.InterNetwork, SocketType.Stream, ProtocolType.Tcp);
        var endpoint = new IPEndPoint(IPAddress.Loopback, port);
        if (OperatingSystem.IsWindows())
        {
            socket.ExclusiveAddressUse = true;
            socket.Bind(endpoint);
            return socket;
        }
        var address = endpoint.Serialize();
        Assert.Equal(0, bind(socket.SafeHandle, address.Buffer.ToArray(), address.Size));
        return socket;
    }

    [DllImport("libc", SetLastError = true)]
    private static extern int bind(SafeSocketHandle socket, byte[] address, int length);
}
