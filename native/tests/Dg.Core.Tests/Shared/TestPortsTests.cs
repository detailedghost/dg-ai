using System.Collections.Concurrent;
using System.Net;
using System.Net.Sockets;

namespace Dg.Core.Tests.Shared;

public sealed class TestPortsTests
{
    [Fact]
    public void Free_ParallelCallers_GetDistinctBindablePortsBelowTheOsRange()
    {
        var ports = new ConcurrentBag<int>();

        Parallel.For(0, 200, _ => ports.Add(TestPorts.Free()));

        Assert.Equal(200, ports.Distinct().Count());
        Assert.All(ports, static port => Assert.InRange(port, TestPorts.First, TestPorts.First + TestPorts.Count - 1));
        using var listener = new TcpListener(IPAddress.Loopback, ports.First());
        listener.Start();
    }
}
